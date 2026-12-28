import fs from 'node:fs';

const logFile = process.env.FAKE_BROWSER_LOG;
if (logFile) {
  fs.appendFileSync(logFile, process.argv.slice(2).join(' ') + '\n', 'utf8');
}
