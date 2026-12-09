const fs = require('fs');
let code = fs.readFileSync('database/src/index.ts', 'utf8');

// 1. In createSessionInDb
code = code.replace(
  "?, ?, ?, 'MANUAL', ?, ?",
  "?, ?, ?, ?, ?, ?"
);
code = code.replace(
  "startMethod,\n      actualStartTimeIso,\n      actualStartTimeIso\n    );\n    updateStation.run(dto.stationId);",
  "'MANUAL',\n      actualStartTimeIso,\n      actualStartTimeIso\n    );\n    updateStation.run(dto.stationId);"
);

// 2. In startScheduledBookingInDb
code = code.replace(
  "station.tier || null,\n      actualStartTimeIso,\n      actualStartTimeIso\n    );\n    updateStation.run(booking.station_id);",
  "station.tier || null,\n      startMethod,\n      actualStartTimeIso,\n      actualStartTimeIso\n    );\n    updateStation.run(booking.station_id);"
);

fs.writeFileSync('database/src/index.ts', code, 'utf8');
console.log('Fixed insert statements parameters matching');
