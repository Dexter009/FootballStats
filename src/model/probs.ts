// src/model/probs.ts

// Minimal Poisson helpers
export function poissonPMF(k: number, lambda: number): number {
  if (lambda <= 0) return k === 0 ? 1 : 0;
  let logP = -lambda; // start with e^{-lambda}
  for (let i = 1; i <= k; i++) logP += Math.log(lambda) - Math.log(i);
  return Math.exp(logP);
}

export type OutcomeProbs = {
  lambdaHome: number;
  lambdaAway: number;
  pHome: number;
  pDraw: number;
  pAway: number;
  pBTTS: number;
  pOver25: number;
};

export function outcomeProbs(
  lambdaHome: number,
  lambdaAway: number,
  maxGoals = 10
): OutcomeProbs {
  // Precompute PMFs
  const ph: number[] = Array.from({ length: maxGoals + 1 }, (_, k) => poissonPMF(k, lambdaHome));
  const pa: number[] = Array.from({ length: maxGoals + 1 }, (_, k) => poissonPMF(k, lambdaAway));

  let pHome = 0, pDraw = 0, pAway = 0, pBTTS = 0, pOver25 = 0;

  for (let h = 0; h <= maxGoals; h++) {
    for (let a = 0; a <= maxGoals; a++) {
      const p = ph[h] * pa[a];
      if (h > a) pHome += p;
      else if (h === a) pDraw += p;
      else pAway += p;

      if (h >= 1 && a >= 1) pBTTS += p;
      if (h + a > 2) pOver25 += p;
    }
  }
  // tiny mass beyond maxGoals; normalize lightly
  const total = pHome + pDraw + pAway;
  if (total > 0.999 && total < 1.001) {
    pHome /= total; pDraw /= total; pAway /= total;
  }

  return { lambdaHome, lambdaAway, pHome, pDraw, pAway, pBTTS, pOver25 };
}

// --- Simple expected goals builder ---
// Uses: FBR team stats: avgXG (attack), avgGA (keeper goals-against proxy)
// Blend them + home edge. Clamp to [0.2, 3.0] to avoid trash outputs early-season.
export type TeamStrength = { avgXG: number; avgGA: number };

export function buildLambdas(
  home: TeamStrength,
  away: TeamStrength,
  homeEdge = 0.25
): { lambdaHome: number; lambdaAway: number } {
  const rawHome = (home.avgXG + away.avgGA) / 2 + homeEdge;
  const rawAway = (away.avgXG + home.avgGA) / 2;

  const lambdaHome = Math.min(3.0, Math.max(0.2, rawHome));
  const lambdaAway = Math.min(3.0, Math.max(0.2, rawAway));
  return { lambdaHome, lambdaAway };
}
