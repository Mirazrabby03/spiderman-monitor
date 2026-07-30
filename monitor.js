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
  // Cineplex Settings - SKS Tower & Center Point only
  locationIds: [3, 5],  // SKS Tower, Center Point
  movieId: 1716,
  daysAhead: 14,  // Search next 14 days

  // Time Filter - Only shows after this time (24h format)
  minShowTime: '12:00',  // Only afternoon/evening shows

  // Seat Matching
  mode: 'adj',        // 'adj' for adjacent seats, 'any' for any available
  blockSizes: [2, 4], // Alert if 2 OR 4 seats found

  // Monitoring
  intervalSeconds: 30,

  // Telegram Settings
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

// Track already alerted shows to avoid spam
const alertedShows = new Set();

// ============ HELPER FUNCTIONS ============
function log(message) {
  const timestamp = new Date().toLocaleString('en-US', {
    timeZone: 'Asia/Dhaka',
    hour12: false
  });
  console.log(`[${timestamp}] ${message}`);
}

// Generate dates for the next N days
function getNextDates(days) {
  const dates = [];
  const today = new Date();
  for (let i = 0; i < days; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);
    dates.push(date.toISOString().split('T')[0]); // YYYY-MM-DD format
  }
  return dates;
}

// Check if show time is after minimum time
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

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`);
  }

  return response.json();
}

// Find consecutive seat runs (adjacent seats in same row)
function findSeatRuns(seats) {
  const byRow = {};

  seats.forEach(seat => {
    if (!byRow[seat.rowPosition]) {
      byRow[seat.rowPosition] = [];
    }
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

// ============ TELEGRAM NOTIFICATION ============
async function sendTelegram(message) {
  const url = `https://api.telegram.org/bot${CONFIG.telegram.botToken}/sendMessage`;

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: CONFIG.telegram.chatId,
        text: message,
        parse_mode: 'HTML'
      })
    });

    if (response.ok) {
      log('✅ Telegram notification sent!');
      return true;
    } else {
      const error = await response.text();
      log(`❌ Telegram failed: ${error}`);
      return false;
    }
  } catch (error) {
    log(`❌ Telegram error: ${error.message}`);
    return false;
  }
}

// ============ MAIN SCAN FUNCTION ============
async function scan() {
  const dates = getNextDates(CONFIG.daysAhead);
  log(`🔍 Scanning ${CONFIG.locationIds.length} theaters, ${dates.length} days, shows after ${CONFIG.minShowTime}...`);

  const hits = [];
  let totalShows = 0;
  let skippedMorning = 0;

  // Loop through ALL locations
  for (const locationId of CONFIG.locationIds) {
    const locationName = LOCATIONS[locationId] || `Location ${locationId}`;
    log(`\n📍 ${locationName}`);

    for (const date of dates) {
      try {
        const showsResponse = await apiCall('get-shows', {
          location: locationId,
          movieId: CONFIG.movieId,
          showDate: date
        });

        if (!showsResponse?.data) {
          continue;
        }

        for (const hall of showsResponse.data) {
          for (const show of (hall.showTimes || [])) {
            const showTime = show.showTime.slice(0, 5);

            // Skip morning shows (before minShowTime)
            if (!isAfterMinTime(showTime, CONFIG.minShowTime)) {
              skippedMorning++;
              continue;
            }

            totalShows++;

            // Get ticket price
            const price = show.seatPrices?.[0]?.unitPrice || 'N/A';

            try {
              const seatResponse = await apiCall('get-seat', {
                location: locationId,
                programId: show.programId
              });

              // Extract all seats
              const allSeats = [];
              (seatResponse?.data?.seatTypes || []).forEach(type => {
                (type.seatStatus || []).forEach(seat => allSeats.push(seat));
              });

              // Filter available seats (seatStatus === 1)
              const available = allSeats.filter(s => s.seatStatus === 1);
              const runs = findSeatRuns(available);
              const bestRun = runs.length ? runs[0].length : 0;

              // Check if it matches our criteria
              let hit = false;
              let detail = '';

              if (CONFIG.mode === 'adj') {
                for (const size of CONFIG.blockSizes) {
                  const matchingRun = runs.find(r => r.length >= size);
                  if (matchingRun) {
                    hit = true;
                    const seatNames = matchingRun.slice(0, size).map(s => s.seatTitle).join(', ');
                    detail = `${size} adjacent seats (${seatNames})`;
                    break;
                  }
                }
              } else {
                if (CONFIG.blockSizes.some(size => available.length >= size)) {
                  hit = true;
                  detail = `${available.length} seats available`;
                }
              }

              // Log show status
              const status = hit ? '🎯 HIT' : '  ';
              log(`   ${status} ${date} | ${hall.screenTitle} | ${showTime} | ৳${price} | Avail: ${available.length} | Run: ${bestRun}`);

              // Track hits (avoid duplicate alerts)
              if (hit) {
                const key = `${show.programId}|${detail}`;
                if (!alertedShows.has(key)) {
                  alertedShows.add(key);
                  hits.push({
                    locationId: locationId,
                    locationName: locationName,
                    date: date,
                    hall: hall.screenTitle,
                    time: showTime,
                    price: price,
                    detail: detail,
                    programId: show.programId
                  });
                }
              }

            } catch (seatError) {
              log(`   ⚠️ Seat fetch error for program ${show.programId}`);
            }

            // Small delay between seat requests
            await new Promise(r => setTimeout(r, 150));
          }
        }

      } catch (error) {
        log(`   ❌ Error fetching shows: ${error.message}`);
      }
    }
  }

  log(`\n📊 Checked ${totalShows} afternoon/evening shows (skipped ${skippedMorning} morning shows)`);

  // Send Telegram if we found new hits
  if (hits.length > 0) {
    log(`🎉 Found ${hits.length} new matching show(s)!`);

    // Group hits by location
    const byLocation = {};
    hits.forEach(h => {
      if (!byLocation[h.locationName]) byLocation[h.locationName] = [];
      byLocation[h.locationName].push(h);
    });

    const message = `🕷️ <b>Spider-Man Seats Available!</b>

${Object.entries(byLocation).map(([loc, shows]) => `📍 <b>${loc}</b>
${shows.map(h => `🎬 ${h.hall} | ${h.date} | ${h.time}
💰 ৳${h.price} | ✅ ${h.detail}`).join('\n\n')}`).join('\n\n')}

🎟️ Book now: https://cineplexbd.com`;

    await sendTelegram(message);
  }
}

// ============ START MONITORING ============
async function start() {
  console.log('');
  console.log('╔════════════════════════════════════════════════════════╗');
  console.log('║       🕷️  Spider-Man Seat Monitor (Node.js)            ║');
  console.log('╠════════════════════════════════════════════════════════╣');
  console.log('║  Theaters:                                             ║');
  CONFIG.locationIds.forEach(id => {
    const name = LOCATIONS[id] || `Location ${id}`;
    console.log(`║    • ${name.padEnd(47)}║`);
  });
  console.log('╠════════════════════════════════════════════════════════╣');
  console.log(`║  Days ahead: ${CONFIG.daysAhead} days                                 ║`);
  console.log(`║  Show times: After ${CONFIG.minShowTime} only                        ║`);
  console.log(`║  Looking for: ${CONFIG.blockSizes.join(' or ')} adjacent seats                    ║`);
  console.log(`║  Scan interval: ${CONFIG.intervalSeconds} seconds                            ║`);
  console.log(`║  Notify: Telegram                                      ║`);
  console.log('╚════════════════════════════════════════════════════════╝');
  console.log('');

  // Run first scan immediately
  await scan();

  // Schedule recurring scans
  log(`⏰ Next scan in ${CONFIG.intervalSeconds} seconds...`);
  setInterval(async () => {
    await scan();
    log(`⏰ Next scan in ${CONFIG.intervalSeconds} seconds...`);
  }, CONFIG.intervalSeconds * 1000);
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n👋 Monitor stopped. Goodbye!');
  process.exit(0);
});

// Start the monitor
start().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
