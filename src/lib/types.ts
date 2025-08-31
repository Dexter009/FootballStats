export interface FPLTeam {
    id: number;
    name: string;
    short_name: string;
    code: number;

}

export interface FPLTeamFantasy {
    id: number;
    name: string;
    short_name: string;
    code: number;
}

export interface FPLFixture {
    id: number;
    event: number | null;
    kickoff_time: string | null;
    team_h: number;
    team_a: number;
    finished: boolean;
}