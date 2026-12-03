// One-time: mint the YouTube refresh token the thumbnail job uses. Run on a
// machine with a browser (your PC, not the VPS):
//
//   node scripts/youtube-auth.js <client_secret_….json>   (downloaded from Google Cloud)
//   node scripts/youtube-auth.js <client_id> <client_secret>
//
// Opens Google's consent page; sign in as the channel owner and allow. The
// script catches the redirect on 127.0.0.1 and saves the three YT_* lines to
// thumbnail/out/youtube.env (gitignored) for /etc/arklatex.env on the VPS:
//   ssh arklatex-contabo 'cat >> /etc/arklatex.env' < thumbnail/out/youtube.env
// Needs a "Desktop app" OAuth client (loopback redirects are allowed without
// registering them).
import { createServer } from 'node:http';
import { exec } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCOPE } from '../thumbnail/youtube.js';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '../thumbnail/out/youtube.env');
// Either the client_secret_….json Google Cloud offers for download, or the
// two values by hand.
const argv = process.argv.slice(2);
let [clientId, clientSecret] = argv;
if (argv.length === 1 && argv[0].endsWith('.json')) {
  const json = JSON.parse(await readFile(argv[0], 'utf8'));
  ({ client_id: clientId, client_secret: clientSecret } = json.installed ?? json.web ?? {});
}
if (!clientId || !clientSecret) {
  console.error('usage: node scripts/youtube-auth.js <client_secret_….json>\n       node scripts/youtube-auth.js <client_id> <client_secret>');
  process.exit(1);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const code = url.searchParams.get('code');
  if (!code) {
    res.writeHead(400).end(url.searchParams.get('error') ?? 'no code');
    return;
  }
  try {
    const tok = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        code, client_id: clientId, client_secret: clientSecret,
        redirect_uri: redirect, grant_type: 'authorization_code',
      }),
    }).then(r => r.json());
    if (!tok.refresh_token) throw new Error(JSON.stringify(tok));
    const lines = [
      `YT_CLIENT_ID=${clientId}`,
      `YT_CLIENT_SECRET=${clientSecret}`,
      `YT_REFRESH_TOKEN=${tok.refresh_token}`,
    ].join('\n') + '\n';
    await mkdir(dirname(OUT), { recursive: true });
    await writeFile(OUT, lines, { mode: 0o600 });
    res.writeHead(200, { 'content-type': 'text/plain' }).end('Done — you can close this tab.');
    console.log(`\nSaved the YouTube credentials to ${OUT}`);
    console.log("Install on the VPS:  ssh arklatex-contabo 'cat >> /etc/arklatex.env' < thumbnail/out/youtube.env\n");
  } catch (err) {
    res.writeHead(500).end(String(err));
    console.error('token exchange failed:', err.message);
  } finally {
    server.close();
  }
});

let redirect;
server.listen(0, '127.0.0.1', () => {
  redirect = `http://127.0.0.1:${server.address().port}`;
  const auth = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: clientId, redirect_uri: redirect, response_type: 'code',
    scope: SCOPE, access_type: 'offline', prompt: 'consent',
  });
  console.log(`Opening the consent page (or open it yourself):\n\n${auth}\n`);
  const open = process.platform === 'win32' ? `start "" "${auth}"` : process.platform === 'darwin' ? `open "${auth}"` : `xdg-open "${auth}"`;
  exec(open);
});
