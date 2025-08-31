// src/fbr-export.ts
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

// ---------- Config ----------
const API_KEY = process.env.FBR_API_KEY!;
const BASE_URL = process.env.FBR_BASE_URL ?? 'https://fbrapi.com';
const LEAGUE_ID = Number(process.env.LEAGUE_ID ?? 9); // EPL
const SEASON_ID = String(process.env.SEASON_ID ?? '2025-2026');

// FBR API limit: 1 req / 3s. Use 3.5s for safety.
const SLEEP_MS = 3500;

// ---------- Helpers ----------
const sleep = (ms: number) => new Promise(res => setTimeout(res, ms));

function assertEnv() {
  if (!API_KEY) throw new Error('Missing FBR_API_KEY in .env');
}

async function getJsonOnce<T>(
  endpoint: string,
  params: Record<string, string | number | undefined> = {}
): Promise<T> {
  const url = new URL(endpoint, BASE_URL);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), {
    headers: { 'X-API-Key': API_KEY },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status} for ${url}: ${text.slice(0, 300)}`);
  }
  return res.json() as Promise<T>;
}

// retry wrapper for transient 429/5xx
async function getJson<T>(
  endpoint: string,
  params: Record<string, string | number | undefined> = {},
  tries = 3
): Promise<T> {
  let lastErr: any;
  for (let i = 0; i < tries; i++) {
    try {
      return await getJsonOnce<T>(endpoint, params);
    } catch (e: any) {
      lastErr = e;
      const msg = String(e?.message || '');
      if (/(HTTP 429|HTTP 5\d\d)/.test(msg) && i < tries - 1) {
        await sleep(SLEEP_MS);
        continue;
      }
      break;
    }
  }
  throw lastErr;
}

// Flatten nested objects: a.b.c -> a_b_c
function flatten(obj: any, prefix = ''): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}_${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      Object.assign(out, flatten(v, key));
    } else {
      out[key] = v;
    }
  }
  return out;
}

function toCSV(rows: Record<string, any>[]): string {
  if (rows.length === 0) return '';
  const headerSet = new Set<string>();
  rows.forEach(r => Object.keys(r).forEach(k => headerSet.add(k)));
  const headers = Array.from(headerSet);

  const esc = (val: any) => {
    if (val === null || val === undefined) return '';
    const s = String(val);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };

  const lines = [
    headers.join(','),
    ...rows.map(r => headers.map(h => esc(r[h])).join(','))
  ];
  return lines.join('\n');
}

function ensureDir(p: string) {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

// ---------- API Shapes (subset) ----------
type TeamSeasonStatsResp = {
  data: Array<{
    meta_data: { team_id: string; team_name: string };
    stats: Record<string, any>;
  }>;
};

type StandingsTeam = {
  rk: number;
  team_name: string;
  team_id: string;
  mp: number;
  w: number; d: number; l: number;
  gf: number; ga: number;
  xg?: number; xga?: number;
};

type StandingsTable = {
  standings_type: string;        // e.g. "Overall", "Home", "Away"
  standings: StandingsTeam[];
};

type LeagueStandingsResp = {
  data: StandingsTable[];
};

type PlayerSeasonStatsResp = {
  players: Array<{
    meta_data: {
      player_id: string;
      player_name: string;
      player_country_code?: string;
      age?: number;
      team_id?: string;
      team_name?: string;
    };
    stats: Record<string, any>;
  }>;
};

// ---------- Exporters ----------
/**
 * Preferred: /team-season-stats
 * Fallback on 500: /league-standings (derive avg_xg, avg_ga)
 * Returns:
 *  - teamIds (array)
 *  - teamNames (id -> name)
 */
async function exportTeamSeasonCSV(
  outFile: string,
  leagueId: number,
  seasonId: string
): Promise<{ teamIds: string[]; teamNames: Record<string, string> }> {
  try {
    // Primary source
    const resp = await getJson<TeamSeasonStatsResp>('/team-season-stats', { league_id: leagueId, season_id: seasonId });

    const rows: Record<string, any>[] = [];
    const teamIds: string[] = [];
    const teamNames: Record<string, string> = {};

    for (const entry of resp.data ?? []) {
      const team_id = String(entry?.meta_data?.team_id ?? '');
      const team_name = String(entry?.meta_data?.team_name ?? '');
      if (team_id) {
        teamIds.push(team_id);
        teamNames[team_id] = team_name;
      }
      const flat = {
        ...flatten({ meta: entry.meta_data }),
        ...flatten({ stats: entry.stats }),
      };
      rows.push(flat);
    }

    const csv = toCSV(rows);
    ensureDir(path.dirname(outFile));
    fs.writeFileSync(outFile, csv, 'utf8');
    console.log(`✔ Wrote ${rows.length} teams → ${outFile}`);
    return { teamIds: Array.from(new Set(teamIds)), teamNames };
  } catch (e: any) {
    console.warn('team-season-stats failed; falling back to league-standings…', e?.message || e);
    // Fallback: derive team rows from standings
    const st = await getJson<LeagueStandingsResp>('/league-standings', {
      league_id: leagueId, season_id: seasonId
    });

    // pick "Overall" table; else first
    const table = (st.data || []).find(t => /overall/i.test(t.standings_type)) ?? st.data?.[0];
    if (!table) throw new Error('league-standings returned no data');

    const rows: Record<string, any>[] = [];
    const teamIds: string[] = [];
    const teamNames: Record<string, string> = {};

    for (const t of table.standings ?? []) {
      const team_id = String(t.team_id);
      const team_name = String(t.team_name);
      const mp = Number(t.mp || 0) || 1;
      const xg = Number(t.xg ?? 0);
      const xga = Number(t.xga ?? 0);
      const ga = Number(t.ga ?? 0);

      const stats = {
        // what your app expects:
        stats_stats_avg_xg: xg > 0 ? xg / mp : 0,
        stats_keepers_avg_gls_ag: ga > 0 ? ga / mp : 0,
        // extras (handy later)
        stats_stats_avg_xga: xga > 0 ? xga / mp : 0,
        stats_stats_avg_ga: ga > 0 ? ga / mp : 0,
        stats_stats_matches_played: mp,
      };

      teamIds.push(team_id);
      teamNames[team_id] = team_name;

      rows.push({
        meta_team_id: team_id,
        meta_team_name: team_name,
        ...stats,
      });
    }

    const csv = toCSV(rows);
    ensureDir(path.dirname(outFile));
    fs.writeFileSync(outFile, csv, 'utf8');
    console.log(`✔ Wrote ${rows.length} teams (fallback from standings) → ${outFile}`);
    return { teamIds: Array.from(new Set(teamIds)), teamNames };
  }
}

/**
 * For each team, fetch player-season stats and **inject** meta_team_id + meta_team_name.
 * Continues on per-team failures (warns and skips).
 */
async function exportPlayerSeasonCSV(
  outFile: string,
  leagueId: number,
  seasonId: string,
  teamIds: string[],
  teamNames: Record<string, string>
) {
  if (!teamIds?.length) throw new Error('No team_ids provided for player export');

  const rows: Record<string, any>[] = [];

  for (let i = 0; i < teamIds.length; i++) {
    const team_id = teamIds[i];
    if (i > 0) await sleep(SLEEP_MS);

    console.log(`[${i + 1}/${teamIds.length}] GET /player-season-stats team_id=${team_id}`);
    try {
      const resp = await getJson<PlayerSeasonStatsResp>('/player-season-stats', {
        team_id,
        league_id: leagueId,
        season_id: seasonId
      });

      const team_name = teamNames[team_id] ?? '';

      for (const p of resp.players ?? []) {
        const flat = {
          meta_team_id: team_id,
          meta_team_name: team_name,
          ...flatten({ meta: p.meta_data }),
          ...flatten({ stats: p.stats }),
        };
        rows.push(flat);
      }
    } catch (e: any) {
      console.warn(`⚠ skipping team_id=${team_id}: ${e?.message || e}`);
      continue;
    }
  }

  const csv = toCSV(rows);
  ensureDir(path.dirname(outFile));
  fs.writeFileSync(outFile, csv, 'utf8');
  console.log(`✔ Wrote ${rows.length} players → ${outFile}`);
}

// ---------- Main ----------
async function main() {
  assertEnv();
  console.log(`FBR export → league=${LEAGUE_ID}, season=${SEASON_ID}`);

  const outDir = path.resolve('public', 'data');
  ensureDir(outDir);

  // 1) Team CSV + collect team ids & names (fallback-safe)
  const { teamIds, teamNames } = await exportTeamSeasonCSV(
    path.join(outDir, 'team-season-stats.csv'),
    LEAGUE_ID,
    SEASON_ID
  );

  // 2) Player CSV per team (rate-limited), now injecting team id/name
  await sleep(SLEEP_MS);
  await exportPlayerSeasonCSV(
    path.join(outDir, 'player-season-stats.csv'),
    LEAGUE_ID,
    SEASON_ID,
    teamIds,
    teamNames
  );

  console.log('All done.');
}

main().catch(err => {
  console.error('Export failed:', err?.message || err);
  process.exit(1);
});
