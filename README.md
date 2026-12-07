# Math Race
Live multiplayer math racing, 99math-style. Zero dependencies (Node 18+).

Run locally:  node server.js   then open http://localhost:3000

## Put it online (free, gets you a real URL)
Render.com (easiest):
1. Put this folder in a GitHub repo.
2. Render > New > Web Service > connect the repo.
3. Runtime: Node. Build command: (leave empty). Start command: node server.js
4. Deploy. You get https://your-name.onrender.com. Share it.
Free instances sleep after idle time, so the first load can take ~30s.

Any host that runs Node or Docker works (Railway, Fly.io, a VPS). A Dockerfile is included.
Rooms live in server memory: a restart clears active games (stats are saved in each browser).
The site has no offline mode: with no internet it simply won't load.
