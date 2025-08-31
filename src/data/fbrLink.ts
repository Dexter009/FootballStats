// src/data/fbrLink.ts
import Papa from 'papaparse';

export type TeamStats = {
  fbrTeamId: string;
  name: string;
  avgXG: number;                 // stats_stats_avg_xg
  avgGA: number;                 // stats_keepers_avg_gls_ag (goals conceded per match)
};

export type PlayerRow = {
  meta_player_id: string;
  meta_player_name: string;
  meta_team_id: string;
  meta_team_name: string;
  // ... other columns exist but we only need these to link
};

export type TeamRow = {
  meta_team_id: string;
  meta_team_name: string;
  stats_stats_avg_xg?: string;
  stats_keepers_avg_gls_ag?: string;
  // we ignore the rest for now
};



// ---------- CSV loaders ----------
async function fetchCSV<T = Record<string, string>>(url: string): Promise<T[]> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`);
  const text = await res.text();
  return new Promise<T[]>((resolve, reject) => {
    Papa.parse<T>(text, {
      header: true,
      skipEmptyLines: true,
      dynamicTyping: false,       // keep everything as strings; we’ll coerce manually
      complete: (r) => resolve(r.data as T[]),
      error: (err) => reject(err),
    });
  });
}

const TEAM_CSV_URL = '/data/team-season-stats.csv';
const PLAYER_CSV_URL = '/data/player-season-stats.csv';

// ---------- Normalization & overrides ----------
function nameKey(s: string) {
  return (s || '').toLowerCase().replace(/[^a-z]+/g, '');
}

/**
 * Some FPL names differ from FBref short labels in your CSV.
 * Map FPL normalized name -> FBref normalized name.
 */
// Map FPL normalized name -> FBRef normalized name
const NAME_OVERRIDES: Record<string, string> = {
  // Abbreviations used by FPL → full/alt names used by FBRef
  mancity: 'manchestercity',
  manutd: 'manchesterutd',
  spurs: 'tottenham',
  newcastle: 'newcastleutd',
  westham: 'westham',
  nottmforest: 'notthamforest',   // FPL "Nott'm Forest" → FBRef "Nott'ham Forest"
  // Variants you've already seen / safe duplicates
  wolverhamptonwanderers: 'wolves',
  tottenhamhotspur: 'tottenham',
  newcastleunited: 'newcastleutd',
  westhamunited: 'westham',
  brightonhovealbion: 'brighton',
  nottinghamforest: 'notthamforest',
  leeds: 'leedsunited',
  leedsunited: 'leedsunited',
};


/**
 * Given an FPL "team.name", return the normalized key we should
 * use to find the FBref (FBR) entry.
 */
function keyForFPLName(fplName: string) {
  const raw = nameKey(fplName);
  return NAME_OVERRIDES[raw] ?? raw;
}

// ---------- Public API ----------
export type FBRData = {
  teamStatsById: Map<string, TeamStats>;
  teamStatsByNameKey: Map<string, TeamStats>;
  playersByTeamId: Map<string, PlayerRow[]>;
  playersByNameKey: Map<string, PlayerRow[]>;   // NEW
};

export function normalizeTeamName(s: string) {
  return (s || '').toLowerCase().replace(/[^a-z]+/g, '');
}


/**
 * Load your two CSVs and return in-memory structures we can use in the app.
 */
export async function loadFBRData(): Promise<FBRData> {
  const [teamRows, playerRows] = await Promise.all([
    fetchCSV<TeamRow>(TEAM_CSV_URL),
    fetchCSV<PlayerRow>(PLAYER_CSV_URL),
  ]);

  const teamStatsById = new Map<string, TeamStats>();
  const teamStatsByNameKey = new Map<string, TeamStats>();
  const playersByTeamId = new Map<string, PlayerRow[]>();
  const playersByNameKey = new Map<string, PlayerRow[]>();   // NEW

  // teams
  for (const r of teamRows) {
    const fbrTeamId = String(r.meta_team_id).trim();
    const name = (r.meta_team_name || '').trim();
    const avgXG = Number(r.stats_stats_avg_xg ?? '');
    const avgGA = Number(r.stats_keepers_avg_gls_ag ?? '');
    const stats: TeamStats = {
      fbrTeamId,
      name,
      avgXG: isFinite(avgXG) ? avgXG : 0,
      avgGA: isFinite(avgGA) ? avgGA : 0,
    };
    teamStatsById.set(fbrTeamId, stats);
    teamStatsByNameKey.set(normalizeTeamName(name), stats);
  }

  // players grouped by FBRef team id AND by team name (fallback)
  for (const p of playerRows) {
    const tid = (p.meta_team_id ?? '').toString().trim();
    const tname = (p.meta_team_name ?? '').toString().trim();
    const nkey = normalizeTeamName(tname);

    if (tid) {
      if (!playersByTeamId.has(tid)) playersByTeamId.set(tid, []);
      playersByTeamId.get(tid)!.push(p);
    }

    if (nkey) {
      if (!playersByNameKey.has(nkey)) playersByNameKey.set(nkey, []);
      playersByNameKey.get(nkey)!.push(p);
    }
  }

  return { teamStatsById, teamStatsByNameKey, playersByTeamId, playersByNameKey };
}


/**
 * Build a mapping from FPL team.id -> FBR team_id by comparing names.
 * Pass in the array you already get from /fpl/bootstrap-static (teams).
 */
export function mapFPLTeamsToFBR(
  fplTeams: Array<{ id: number; name: string }>
): (fbr: FBRData) => Map<number, string> {
  return (fbr) => {
    const map = new Map<number, string>();
    for (const t of fplTeams) {
      const wantKey = keyForFPLName(t.name);
      // try exact normalized name match first
      const hit = fbr.teamStatsByNameKey.get(wantKey);
      if (hit) {
        map.set(t.id, hit.fbrTeamId);
        continue;
      }
      // fallback: try substring heuristic (rarely needed)
      let found: TeamStats | undefined;
      for (const [k, v] of fbr.teamStatsByNameKey.entries()) {
        if (k.includes(wantKey) || wantKey.includes(k)) {
          found = v; break;
        }
      }
      if (found) map.set(t.id, found.fbrTeamId);
      else console.warn(`No FBR match for FPL team "${t.name}" (key=${wantKey})`);
    }
    return map;
  };
}
