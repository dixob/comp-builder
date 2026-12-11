// Bridge the local Python ingestion pipeline to the same scorer used by the Worker.
import { readFileSync } from 'node:fs';
import { buildLeaderboard } from '../worker/src/leaderboard.mjs';

const { roster, matches } = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(buildLeaderboard(matches, roster)));
