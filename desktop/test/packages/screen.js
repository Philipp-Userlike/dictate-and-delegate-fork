'use strict';
// A picture of the whole screen, as the person in front of it sees it.
const { execFileSync } = require('child_process');

module.exports = function screen(file) {
  try {
    if (process.platform === 'win32')
      execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`], { stdio: 'pipe' });
    else if (process.platform === 'darwin') execFileSync('screencapture', ['-x', file]);
    else execFileSync('import', ['-window', 'root', file], { stdio: 'pipe' });
  } catch (e) {
    console.log(`no picture ${file}: ${e.message.split('\n')[0]}`);
  }
};
