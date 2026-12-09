const fs = require('fs');
let file = fs.readFileSync("shared/src/utils/timeFormat.ts", "utf8");
file = file.replace('hourW3rd', 'hourWord');
fs.writeFileSync("shared/src/utils/timeFormat.ts", file, "utf8");
console.log('Fixed typo in timeFormat.ts');