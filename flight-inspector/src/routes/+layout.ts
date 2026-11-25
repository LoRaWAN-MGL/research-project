// Client-only app: three.js and canvas need the DOM, and the data is static JSON for now
// (later: the ingest API). adapter-static serves index.html as the SPA fallback.
export const ssr = false;
