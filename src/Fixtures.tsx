// src/Fixtures.tsx
import { useState, useMemo, useEffect } from "react";
import { FPLFixture, FPLTeamFantasy } from "./lib/types";
import { getBootstrap, getFixtures } from "./lib/data";
import { loadFBRData, mapFPLTeamsToFBR, normalizeTeamName } from "./data/fbrLink";
import type { FBRData, PlayerRow } from "./data/fbrLink";
import { buildLambdas, outcomeProbs } from "./model/probs";

function num(x: any): number {
  const n = Number(x);
  return Number.isFinite(n) ? n : 0;
}

export function useFixturesState() {
  const [teams, setTeams] = useState<FPLTeamFantasy[]>([]);
  const [fixtures, setFixtures] = useState<FPLFixture[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // FBR bits
  const [fbr, setFbr] = useState<FBRData | null>(null);
  const [fplToFbr, setFplToFbr] = useState<Map<number, string> | null>(null);

  // UI
  const [activeMatch, setActiveMatch] = useState<FPLFixture | null>(null);

  // Availability factors (per FBR team id)
  const [availFactor, setAvailFactor] = useState<Map<string, number> | null>(null);

  return {
    teams, setTeams,
    fixtures, setFixtures,
    loading, setLoading,
    error, setError,
    fbr, setFbr,
    fplToFbr, setFplToFbr,
    activeMatch, setActiveMatch,
    availFactor, setAvailFactor,
  };
}

function topContributors(list: any[], n = 5) {
  const num = (x: any) => (Number.isFinite(Number(x)) ? Number(x) : 0);

  // Only players who actually featured
  const featured = list.filter(p => {
    const vals = [
      num(p["stats_playingtime_avg_min_starter"]),
      num(p["stats_playingtime_avg_min_sub"]),
      num(p["stats_playingtime_subs"]),
      num(p["stats_stats_matches_played"]),
      num(p["stats_stats_gls"]),
      num(p["stats_stats_min"]),
    ];
    return vals.some(v => v > 0);
  });

  // Sort by minutes, then compute score
  const withScore = featured
    .map(p => {
      const min = num(p["stats_stats_min"]);
      const xg90 = num(p["stats_stats_per90_xg"]);
      const xag90 = num(p["stats_stats_per90_xag"]);
      const gca90 = num(p["stats_gca_per90_gca"]);
      const score = Math.max(0, xg90) + 0.7 * Math.max(0, xag90) + 0.2 * Math.max(0, gca90);
      return { p, min, xg90, xag90, gca90, score };
    })
    .sort((a, b) => b.min - a.min);

  // take top n by minutes, then sort that slice by score desc (nicer ordering)
  const top = withScore.slice(0, n).sort((a, b) => b.score - a.score);

  // Build readable lines for a tooltip
  const lines = top.map(t =>
    `${t.p.meta_player_name}: ${t.score.toFixed(2)}  (xG90 ${t.xg90.toFixed(2)}, xAG90 ${t.xag90.toFixed(2)}, GCA90 ${t.gca90.toFixed(2)})`
  );

  return { top, lines };
}


export default function Fixtures() {
  const {
    teams, setTeams,
    fixtures, setFixtures,
    loading, setLoading,
    error, setError,
    fbr, setFbr,
    fplToFbr, setFplToFbr,
    activeMatch, setActiveMatch,
    availFactor, setAvailFactor,
  } = useFixturesState();

  // Initial data load
  useEffect(() => {
    let mounted = true;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        // 1) FPL data (teams + fixtures)
        const [teamsArr, fixturesArr] = await Promise.all([getBootstrap(), getFixtures()]);
        if (!mounted) return;
        setTeams(teamsArr);
        setFixtures(fixturesArr);

        // 2) FBR data & map FPL -> FBR teams
        const fbrData = await loadFBRData();
        if (!mounted) return;
        setFbr(fbrData);

        const fplToFbrMap = mapFPLTeamsToFBR(teamsArr)(fbrData);
        setFplToFbr(fplToFbrMap);
      } catch (e: any) {
        if (!mounted) return;
        setError(e?.message || "Failed to load data");
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => { mounted = false; };
  }, [setTeams, setFixtures, setLoading, setError, setFbr, setFplToFbr]);

  // Build a per-team availability factor from player CSV once FBR is loaded.
  useEffect(() => {
    if (!fbr) return;

    // compute score per team: sum of top-10 players (by minutes) of (xG/90 + 0.7*xAG/90 + 0.2*GCA/90)
    const teamIds = Array.from(fbr.teamStatsById.keys());
    const perTeamScore = new Map<string, number>();

    for (const tid of teamIds) {
      // get players by id, fallback by normalized name
      let list: PlayerRow[] = fbr.playersByTeamId.get(tid) ?? [];
      if (list.length === 0) {
        const ts = fbr.teamStatsById.get(tid);
        if (ts) {
          const key = normalizeTeamName(ts.name);
          list = fbr.playersByNameKey.get(key) ?? [];
        }
      }

      // sort by minutes, take top 10
      const withMin = list.map(p => ({ p, min: num((p as any)["stats_stats_min"]) }));
      withMin.sort((a, b) => b.min - a.min);
      const top = withMin.slice(0, 10).map(x => x.p);

      // compute score
      let score = 0;
      for (const p of top) {
        const xg90 = num((p as any)["stats_stats_per90_xg"]);
        const xag90 = num((p as any)["stats_stats_per90_xag"]);
        const gca90 = num((p as any)["stats_gca_per90_gca"]);
        score += Math.max(0, xg90) + 0.7 * Math.max(0, xag90) + 0.2 * Math.max(0, gca90);
      }

      // if we basically have no data (e.g. API 500 for that team), mark as NaN to get neutral factor later
      if (top.length < 3 || !Number.isFinite(score) || score <= 0) score = NaN;

      perTeamScore.set(tid, score);
    }

    // league median for scaling
    const vals = Array.from(perTeamScore.values()).filter(v => Number.isFinite(v) && v > 0) as number[];
    const sorted = [...vals].sort((a, b) => a - b);
    const median =
      sorted.length === 0
        ? 1
        : sorted.length % 2
        ? sorted[(sorted.length - 1) / 2]
        : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;

    const factors = new Map<string, number>();
    for (const [tid, score] of perTeamScore) {
      // if missing/NaN, be neutral (1.0); else clamp to [0.8, 1.2]
      const raw = Number.isFinite(score) && median > 0 ? (score as number) / median : 1;
      const factor = Math.max(0.8, Math.min(1.2, raw));
      factors.set(tid, factor);
    }
    setAvailFactor(factors);
  }, [fbr, setAvailFactor]);

  const teamsById = useMemo(() => {
    const map = new Map<number, FPLTeamFantasy>();
    teams.forEach(t => map.set(t.id, t));
    return map;
  }, [teams]);

  const upcoming = useMemo(() => {
    const now = Date.now();
    return fixtures
      .filter(f => f.kickoff_time && new Date(f.kickoff_time).getTime() >= now)
      .sort((a, b) => new Date(a.kickoff_time || 0).getTime() - new Date(b.kickoff_time || 0).getTime())
      .slice(0, 60);
  }, [fixtures]);

  // ---- Helpers ----
  function fmtPct(x: number | undefined) {
    if (typeof x !== "number" || !isFinite(x)) return "-";
    return `${(100 * x).toFixed(1)}%`;
  }

  function getFixtureStrengths(f: FPLFixture) {
    if (!fbr || !fplToFbr) return null;

    const fbrHomeId = fplToFbr.get(f.team_h);
    const fbrAwayId = fplToFbr.get(f.team_a);
    if (!fbrHomeId || !fbrAwayId) return null;

    const home = fbr.teamStatsById.get(fbrHomeId);
    const away = fbr.teamStatsById.get(fbrAwayId);
    if (!home || !away) return null;

    const homeAF = availFactor?.get(fbrHomeId) ?? 1;
    const awayAF = availFactor?.get(fbrAwayId) ?? 1;

    // adjust only the attack (avgXG) for availability; keep avgGA as-is for now
    const adjHomeAvgXG = home.avgXG * homeAF;
    const adjAwayAvgXG = away.avgXG * awayAF;

    return {
      fbrHomeId, fbrAwayId,
      homeName: teamsById.get(f.team_h)?.name || String(f.team_h),
      awayName: teamsById.get(f.team_a)?.name || String(f.team_a),
      homeAvgXG: adjHomeAvgXG,
      homeAvgGA: home.avgGA,
      awayAvgXG: adjAwayAvgXG,
      awayAvgGA: away.avgGA,
      homeAF,
      awayAF,
    };
  }

  // Decide if a player has *featured this season* (basic availability proxy)
  function playerPlayedThisSeason(p: PlayerRow & Record<string, any>): boolean {
    const vals = [
      num(p["stats_playingtime_avg_min_starter"]),
      num(p["stats_playingtime_avg_min_sub"]),
      num(p["stats_playingtime_subs"]),
      num(p["stats_stats_matches_played"]),
      num(p["stats_stats_gls"]),
    ];
    return vals.some(v => v > 0);
  }

  function getAvailablePlayers(fbrTeamId: string): { active: PlayerRow[]; inactive: PlayerRow[]; reason?: string } {
    if (!fbr) return { active: [], inactive: [], reason: 'No FBR data loaded.' };

    // 1) by team id
    let list: PlayerRow[] = fbr.playersByTeamId.get(fbrTeamId) ?? [];

    // 2) fallback by team name
    if (list.length === 0) {
      const ts = fbr.teamStatsById.get(fbrTeamId);
      if (ts) {
        const key = normalizeTeamName(ts.name);
        list = fbr.playersByNameKey.get(key) ?? [];
      }
    }

    if (list.length === 0) {
      return { active: [], inactive: [], reason: 'No player rows available for this team yet (API upstream empty).' };
    }

    const active: PlayerRow[] = [];
    const inactive: PlayerRow[] = [];
    for (const p of list) {
      (playerPlayedThisSeason(p as any) ? active : inactive).push(p);
    }

    active.sort((a, b) => a.meta_player_name.localeCompare(b.meta_player_name));
    inactive.sort((a, b) => a.meta_player_name.localeCompare(b.meta_player_name));
    return { active, inactive };
  }

  const details = useMemo(() => {
    if (!activeMatch) return null;
    const s = getFixtureStrengths(activeMatch);
    if (!s) {
      return {
        title: "No FBR mapping for one or both teams yet.",
        lines: [] as string[],
        players: null as null | {
          home: { active: PlayerRow[]; inactive: PlayerRow[]; reason?: string };
          away: { active: PlayerRow[]; inactive: PlayerRow[]; reason?: string };
        }
      };
    }
    // probabilities with availability-adjusted attack
    const { lambdaHome, lambdaAway } = buildLambdas(
      { avgXG: s.homeAvgXG, avgGA: s.homeAvgGA },
      { avgXG: s.awayAvgXG, avgGA: s.awayAvgGA },
      0.25 // home edge
    );
    const out = outcomeProbs(lambdaHome, lambdaAway, 10);
    const lines = [
      `xG (λ): ${out.lambdaHome.toFixed(2)} – ${out.lambdaAway.toFixed(2)}`,
      `W/D/L: ${fmtPct(out.pHome)} / ${fmtPct(out.pDraw)} / ${fmtPct(out.pAway)}`,
      `BTTS Yes: ${fmtPct(out.pBTTS)}`,
      `Over 2.5: ${fmtPct(out.pOver25)}`,
      `Availability factor: Home ${s.homeAF.toFixed(2)} · Away ${s.awayAF.toFixed(2)}`,
    ];

    // available players (played this season)
    const homePlayers = getAvailablePlayers(s.fbrHomeId);
    const awayPlayers = getAvailablePlayers(s.fbrAwayId);
    const homeTop = topContributors(homePlayers.active, 5);
    const awayTop = topContributors(awayPlayers.active, 5);

    const homeTooltip = homeTop.lines.join('\n') || 'No contributors yet.';
    const awayTooltip = awayTop.lines.join('\n') || 'No contributors yet.';

    return {
        title: `${s.homeName} vs ${s.awayName}`,
        lines,
        players: { home: homePlayers, away: awayPlayers },
        tooltips: { home: homeTooltip, away: awayTooltip } // <— add this
    };
  }, [activeMatch, fbr, fplToFbr, teamsById, availFactor]);

  

  if (loading) return <div>Loading…</div>;
  if (error) return <div style={{ color: "#b91c1c" }}>{error}</div>;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 16 }}>
      {/* Matches list */}
      <section style={{ border: "1px solid #e5e7eb", borderRadius: 12, padding: 12 }}>
        <h2 style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>Upcoming matches</h2>
        {upcoming.length === 0 && <div style={{ color: "#6b7280" }}>No upcoming fixtures found.</div>}
        <div>
          {upcoming.map(m => {
            const h = teamsById.get(m.team_h);
            const a = teamsById.get(m.team_a);
            return (
              <button
                key={m.id}
                onClick={() => setActiveMatch(m)}
                style={{
                  width: "100%",
                  textAlign: "left",
                  padding: 10,
                  borderRadius: 10,
                  border: "1px solid #e5e7eb",
                  marginBottom: 8,
                  background: activeMatch?.id === m.id ? "#f0f9ff" : "#fff",
                  cursor: "pointer"
                }}
              >
                <div style={{ fontSize: 12, color: "#6b7280" }}>
                  {m.kickoff_time ? new Date(m.kickoff_time).toLocaleString() : "TBD"}
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 4 }}>
                  <span style={{ fontWeight: 600 }}>{h?.short_name || h?.name || m.team_h}</span>
                  <span style={{ color: "#6b7280" }}>vs</span>
                  <span style={{ fontWeight: 600 }}>{a?.short_name || a?.name || m.team_a}</span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Details panel */}
      <aside style={{ border: "1px solid #e5e7eb", borderRadius: 12, padding: 12 }}>
        <h3 style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>Match details</h3>
        {!activeMatch && (
          <div style={{ color: "#6b7280" }}>
            Click a match to see xG and probabilities, plus the “Available players” list and availability factors.
          </div>
        )}

        {activeMatch && details && (
          <div>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>{details.title}</div>
            <pre style={{ whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.35, marginBottom: 10 }}>
              {details.lines.join("\n")}
            </pre>

            {details.players ? (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                {/* Home players */}
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>
                    Home — Available ({details.players.home.active.length})
                    <span
                      title={details.tooltips?.home ?? ''}
                      style={{
                        marginLeft: 6,
                        cursor: 'help',
                        display: 'inline-block',
                        borderRadius: '9999px',
                        border: '1px solid #93c5fd',
                        padding: '0 6px',
                        fontSize: 11,
                        color: '#1d4ed8',
                        background: '#eff6ff',
                        verticalAlign: 'middle'
                      }}
                    >
                      ⓘ Top 5
                    </span>
                  </div>
                  {details.players.home.active.length === 0 && (
                    <div style={{ color: "#6b7280", fontSize: 12, marginBottom: 6 }}>
                      {details.players.home.reason ?? 'No data yet.'}
                    </div>
                  )}
                  <ul style={{ margin: 0, paddingLeft: 16, maxHeight: 220, overflow: "auto" }}>
                    {details.players.home.active.slice(0, 30).map((p) => (
                      <li key={p.meta_player_id}>{p.meta_player_name}</li>
                    ))}
                  </ul>
                </div>

                {/* Away players */}
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>
                    Away — Available ({details.players.away.active.length})
                    <span
                      title={details.tooltips?.away ?? ''}
                      style={{
                        marginLeft: 6,
                        cursor: 'help',
                        display: 'inline-block',
                        borderRadius: '9999px',
                        border: '1px solid #93c5fd',
                        padding: '0 6px',
                        fontSize: 11,
                        color: '#1d4ed8',
                        background: '#eff6ff',
                        verticalAlign: 'middle'
                      }}
                    >
                      ⓘ Top 5
                    </span>
                  </div>
                  {details.players.away.active.length === 0 && (
                    <div style={{ color: "#6b7280", fontSize: 12, marginBottom: 6 }}>
                      {details.players.away.reason ?? 'No data yet.'}
                    </div>
                  )}
                  <ul style={{ margin: 0, paddingLeft: 16, maxHeight: 220, overflow: "auto" }}>
                    {details.players.away.active.slice(0, 30).map((p) => (
                      <li key={p.meta_player_id}>{p.meta_player_name}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : (
              <div style={{ color: "#6b7280" }}>No FBR mapping for team players yet.</div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
