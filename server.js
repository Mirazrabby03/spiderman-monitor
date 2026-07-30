const http = require('http');

// ============ LOCATION NAMES ============
const LOCATIONS = {
  1: 'Bashundhara City, Panthapath',
  2: 'Shimanto Shambhar, Dhanmondi',
  3: 'SKS Tower, Mohakhali',
  4: 'Sony Square, Mirpur',
  5: 'Center Point'
};

// ============ CONFIGURATION ============
const CONFIG = {
  locationIds: [3, 5],  // SKS Tower & Center Point only
  movieId: 1716,
  daysAhead: 14,
  minShowTime: '12:00',
  mode: 'adj',
  blockSizes: [2, 4],
  intervalSeconds: 30,
  port: process.env.PORT || 3000,
  telegram: {
    botToken: '8529234476:AAF9wGoD_rCvqlKX30Jv7BvZOFdoclCABuk',
    chatId: '1969170783'
  }
};

// ============ API SETUP ============
const API_BASE = 'https://cineplex-ticket-api.cineplexbd.com/api/v1/';
const HEADERS = {
  'Accept': 'application/json',
  'Content-Type': 'application/json',
  'device-key': '5fc8d49405cb8d27678b43f2f8d1de3f45f8bdaf0a98bd61e60f7334926fcfc9',
  'application': 'application/json',
  'appsource': 'web',
  'Authorization': 'Bearer 1323213|CINE-TICKET-TXfImI1oBM51L6e6BpuivfzFVlXqtjre3ZP5ft0G99a2eaa1'
};

// State
const alertedShows = new Set();
let scanResults = [];
let lastScanTime = null;
let isScanning = false;
let logs = [];

function addLog(message) {
  const timestamp = new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka', hour12: false });
  const logEntry = `[${timestamp}] ${message}`;
  logs.unshift(logEntry);
  if (logs.length > 100) logs.pop();
  console.log(logEntry);
}

function getNextDates(days) {
  const dates = [];
  const today = new Date();
  for (let i = 0; i < days; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);
    dates.push(date.toISOString().split('T')[0]);
  }
  return dates;
}

function isAfterMinTime(showTime, minTime) {
  const [showH, showM] = showTime.split(':').map(Number);
  const [minH, minM] = minTime.split(':').map(Number);
  return (showH > minH) || (showH === minH && showM >= minM);
}

async function apiCall(endpoint, body) {
  const response = await fetch(API_BASE + endpoint, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`API error: ${response.status}`);
  return response.json();
}

function findSeatRuns(seats) {
  const byRow = {};
  seats.forEach(seat => {
    if (!byRow[seat.rowPosition]) byRow[seat.rowPosition] = [];
    byRow[seat.rowPosition].push(seat);
  });
  const runs = [];
  Object.values(byRow).forEach(rowSeats => {
    rowSeats.sort((a, b) => a.colPosition - b.colPosition);
    let currentRun = [rowSeats[0]];
    for (let i = 1; i < rowSeats.length; i++) {
      if (rowSeats[i].colPosition === rowSeats[i - 1].colPosition + 1) {
        currentRun.push(rowSeats[i]);
      } else {
        runs.push(currentRun);
        currentRun = [rowSeats[i]];
      }
    }
    runs.push(currentRun);
  });
  return runs.sort((a, b) => b.length - a.length);
}

async function sendTelegram(message) {
  const url = `https://api.telegram.org/bot${CONFIG.telegram.botToken}/sendMessage`;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: CONFIG.telegram.chatId, text: message, parse_mode: 'HTML' })
    });
    addLog('✅ Telegram notification sent!');
  } catch (error) {
    addLog(`❌ Telegram error: ${error.message}`);
  }
}

async function scan() {
  if (isScanning) return;
  isScanning = true;

  const dates = getNextDates(CONFIG.daysAhead);
  addLog(`🔍 Scanning ${CONFIG.locationIds.length} theaters...`);

  const results = [];
  const hits = [];

  for (const locationId of CONFIG.locationIds) {
    const locationName = LOCATIONS[locationId] || `Location ${locationId}`;

    for (const date of dates) {
      try {
        const showsResponse = await apiCall('get-shows', {
          location: locationId,
          movieId: CONFIG.movieId,
          showDate: date
        });

        if (!showsResponse?.data) continue;

        for (const hall of showsResponse.data) {
          for (const show of (hall.showTimes || [])) {
            const showTime = show.showTime.slice(0, 5);
            if (!isAfterMinTime(showTime, CONFIG.minShowTime)) continue;

            const price = show.seatPrices?.[0]?.unitPrice || 0;

            try {
              const seatResponse = await apiCall('get-seat', {
                location: locationId,
                programId: show.programId
              });

              const allSeats = [];
              (seatResponse?.data?.seatTypes || []).forEach(type => {
                (type.seatStatus || []).forEach(seat => allSeats.push(seat));
              });

              const available = allSeats.filter(s => s.seatStatus === 1);
              const runs = findSeatRuns(available);
              const bestRun = runs.length ? runs[0].length : 0;

              let hit = false;
              let detail = '';

              if (CONFIG.mode === 'adj') {
                for (const size of CONFIG.blockSizes) {
                  const matchingRun = runs.find(r => r.length >= size);
                  if (matchingRun) {
                    hit = true;
                    const seatNames = matchingRun.slice(0, size).map(s => s.seatTitle).join(', ');
                    detail = `${size} adjacent (${seatNames})`;
                    break;
                  }
                }
              }

              results.push({
                locationId,
                locationName,
                date,
                hall: hall.screenTitle,
                time: showTime,
                price,
                available: available.length,
                bestRun,
                hit,
                detail
              });

              if (hit) {
                const key = `${show.programId}|${detail}`;
                if (!alertedShows.has(key)) {
                  alertedShows.add(key);
                  hits.push({ locationName, hall: hall.screenTitle, date, time: showTime, price, detail });
                }
              }

            } catch (e) { }
            await new Promise(r => setTimeout(r, 100));
          }
        }
      } catch (e) { }
    }
  }

  scanResults = results;
  lastScanTime = new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka', hour12: false });
  isScanning = false;

  addLog(`📊 Scan complete. ${results.length} shows checked. ${hits.length} new hits.`);

  if (hits.length > 0) {
    const message = `🕷️ <b>Spider-Man Seats Available!</b>\n\n${hits.map(h =>
      `📍 <b>${h.locationName}</b>\n🎬 ${h.hall} | ${h.date} | ${h.time}\n💰 ৳${h.price} | ✅ ${h.detail}`
    ).join('\n\n')}\n\n🎟️ Book now: https://cineplexbd.com`;
    await sendTelegram(message);
  }
}

// HTML Dashboard
const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>🕷️ Spider-Man Seat Monitor</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%); color: #e6edf3; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; min-height: 100vh; padding: 20px; }
    .container { max-width: 1200px; margin: 0 auto; }
    h1 { color: #e94560; font-size: 28px; margin-bottom: 20px; display: flex; align-items: center; gap: 10px; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 15px; margin-bottom: 20px; }
    .stat { background: rgba(255,255,255,0.05); border-radius: 12px; padding: 15px; text-align: center; }
    .stat-value { font-size: 24px; font-weight: bold; color: #3fb950; }
    .stat-label { font-size: 12px; color: #8b949e; margin-top: 5px; }
    .card { background: rgba(255,255,255,0.05); border-radius: 12px; padding: 20px; margin-bottom: 20px; }
    .card-title { font-size: 16px; font-weight: 600; margin-bottom: 15px; color: #58a6ff; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 10px 8px; text-align: left; border-bottom: 1px solid rgba(255,255,255,0.1); }
    th { color: #8b949e; font-weight: 500; }
    .hit { background: rgba(63, 185, 80, 0.15); }
    .hit td { color: #3fb950; font-weight: 600; }
    .price { color: #f0883e; }
    .available { color: #3fb950; }
    .soldout { color: #f85149; }
    .log { background: #0d1117; border-radius: 8px; padding: 15px; font-family: monospace; font-size: 12px; max-height: 200px; overflow-y: auto; }
    .log-entry { padding: 3px 0; color: #8b949e; }
    .scanning { animation: pulse 1.5s infinite; }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
    .refresh-info { font-size: 12px; color: #8b949e; margin-bottom: 10px; }
    .location-header { background: rgba(233, 69, 96, 0.2); color: #e94560; font-weight: 600; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 12px; font-size: 11px; font-weight: 600; }
    .badge-hit { background: #238636; color: #fff; }
    .badge-soldout { background: #f85149; color: #fff; }
  </style>
</head>
<body>
  <div class="container">
    <h1>🕷️ Spider-Man Seat Monitor</h1>

    <div class="stats">
      <div class="stat">
        <div class="stat-value" id="totalShows">-</div>
        <div class="stat-label">Shows Checked</div>
      </div>
      <div class="stat">
        <div class="stat-value" id="hitsCount">-</div>
        <div class="stat-label">Seats Available</div>
      </div>
      <div class="stat">
        <div class="stat-value" id="theaters">5</div>
        <div class="stat-label">Theaters</div>
      </div>
      <div class="stat">
        <div class="stat-value" id="status">⏳</div>
        <div class="stat-label">Status</div>
      </div>
    </div>

    <div class="card">
      <div class="card-title">🎬 Show Availability (After 12:00 PM)</div>
      <div class="refresh-info">Last scan: <span id="lastScan">Never</span> | Auto-refresh every 5s</div>
      <div style="overflow-x: auto;">
        <table>
          <thead>
            <tr>
              <th>Theater</th>
              <th>Hall</th>
              <th>Date</th>
              <th>Time</th>
              <th>Price</th>
              <th>Available</th>
              <th>Adjacent</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody id="resultsBody"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-title">📋 Activity Log</div>
      <div class="log" id="logContainer"></div>
    </div>
  </div>

  <script>
    async function fetchData() {
      try {
        const res = await fetch('/api/status');
        const data = await res.json();

        document.getElementById('totalShows').textContent = data.results.length;
        document.getElementById('hitsCount').textContent = data.results.filter(r => r.hit).length;
        document.getElementById('status').textContent = data.isScanning ? '🔄' : '✅';
        document.getElementById('lastScan').textContent = data.lastScanTime || 'Never';

        const tbody = document.getElementById('resultsBody');
        let html = '';
        let currentLocation = '';

        // Sort by location, then date, then time
        const sorted = [...data.results].sort((a, b) => {
          if (a.locationName !== b.locationName) return a.locationName.localeCompare(b.locationName);
          if (a.date !== b.date) return a.date.localeCompare(b.date);
          return a.time.localeCompare(b.time);
        });

        sorted.forEach(r => {
          if (r.locationName !== currentLocation) {
            currentLocation = r.locationName;
            html += '<tr class="location-header"><td colspan="8">📍 ' + r.locationName + '</td></tr>';
          }
          html += '<tr class="' + (r.hit ? 'hit' : '') + '">' +
            '<td></td>' +
            '<td>' + r.hall + '</td>' +
            '<td>' + r.date.slice(5) + '</td>' +
            '<td>' + r.time + '</td>' +
            '<td class="price">৳' + r.price + '</td>' +
            '<td class="' + (r.available > 0 ? 'available' : 'soldout') + '">' + r.available + '</td>' +
            '<td>' + r.bestRun + '</td>' +
            '<td>' + (r.hit ? '<span class="badge badge-hit">✅ ' + r.detail + '</span>' : (r.available === 0 ? '<span class="badge badge-soldout">Sold Out</span>' : '-')) + '</td>' +
            '</tr>';
        });

        tbody.innerHTML = html || '<tr><td colspan="8" style="text-align:center;padding:40px;color:#8b949e;">Waiting for first scan...</td></tr>';

        const logContainer = document.getElementById('logContainer');
        logContainer.innerHTML = data.logs.map(l => '<div class="log-entry">' + l + '</div>').join('');

      } catch (e) {
        console.error('Fetch error:', e);
      }
    }

    fetchData();
    setInterval(fetchData, 5000);
  </script>
</body>
</html>`;

// HTTP Server
const server = http.createServer((req, res) => {
  if (req.url === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      results: scanResults,
      lastScanTime,
      isScanning,
      logs: logs.slice(0, 50)
    }));
  } else {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(HTML);
  }
});

// Start
server.listen(CONFIG.port, () => {
  console.log('');
  console.log('╔════════════════════════════════════════════════════════╗');
  console.log('║     🕷️  Spider-Man Seat Monitor - Web Dashboard        ║');
  console.log('╠════════════════════════════════════════════════════════╣');
  console.log(`║  Dashboard: http://localhost:${CONFIG.port}                      ║`);
  console.log('║  Scanning: 5 theaters, after 12:00 PM, 14 days ahead   ║');
  console.log('║  Interval: Every 30 seconds                            ║');
  console.log('╚════════════════════════════════════════════════════════╝');
  console.log('');

  // Initial scan
  scan();

  // Schedule scans
  setInterval(scan, CONFIG.intervalSeconds * 1000);
});
