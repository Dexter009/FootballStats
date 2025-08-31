import type { FPLFixture, FPLTeam, FPLTeamFantasy } from './types';

// Fetch FPL fixtures
export async function getFixtures(): Promise<FPLFixture[]> {
    const res = await fetch('/fpl/fixtures/');
    if (!res.ok) throw new Error(`Failed to fetch fixtures: ${res.statusText}`);
    return res.json();
}

export async function getBootstrap(): Promise<FPLTeamFantasy[]> {
    const res = await fetch('/fpl/bootstrap-static/', {
        headers: {
            Accept: 'application/json',
        },
    });
    if (!res.ok) throw new Error(`Failed to fetch bootstrap: ${res.statusText}`);
    console.log(res.headers.get('content-type'));
    const data = await res.json();

    const teams = data.teams ?? data;
     return teams.map((team: any) => ({
        id: team.id,
        name: team.name,
        short_name:
            team.shortDisplayName ||
            team.shortName ||
            team.abbreviation ||
            team.name.split(' ').slice(0, 2).join(' '),
        code: team.code ?? team.id,
    }));
}

// Fetch Pulselive teams
export async function getTeams(): Promise<FPLTeam[]> {
    const res = await fetch('/pl/competitions/8/seasons/2025/teams?_limit=20');
    if (!res.ok) throw new Error(`Failed to fetch teams: ${res.statusText}`);
    const data = await res.json();

    // Pulselive returns teams under data.teams or data if not wrapped
    const teams = data.teams ?? data;

    return teams.map((team: any) => ({
        id: team.id,
        name: team.name,
        short_name:
            team.shortDisplayName ||
            team.shortName ||
            team.abbreviation ||
            team.name.split(' ').slice(0, 2).join(' '),
        code: team.code ?? team.id,
    }));
}