import type {
  AnalysisOutput,
  ClaimVerification,
  CollectedEvidence,
  ContradictoryFinding,
  CriticOutput,
  QuestionCategory,
  QuestionComplexity,
  QuestionProfile,
  ResearchDepth,
  ResearchMode,
  ResearchPlan,
  SourceDocument,
  VerificationOutput,
} from '../../src/types/research.ts';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'which', 'when',
  'where', 'how', 'why', 'into', 'over', 'about', 'under', 'between', 'their',
  'have', 'has', 'are', 'was', 'were', 'will', 'would', 'could', 'should', 'does',
  'did', 'can', 'using', 'used', 'based', 'than', 'more', 'most', 'some', 'such',
]);

export function tokenizeNormalized(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

export function extractQuestionDimensions(question: string): string[] {
  const cleaned = question.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  // Strip UI-appended metadata blocks when parsing core question dimensions
  const coreOnly = cleaned
    .replace(/\bSource focus:[^.]+\./gi, '')
    .replace(/\bConstraints:[\s\S]*$/i, '')
    .trim();

  const rawSegments = coreOnly
    .split(/(?:\?\s+|;\s+|\n+|\s+\band\b\s+(?=(?:how|what|why|when|compare|evaluate|analyze|explain)\b))/i)
    .map((s) => s.replace(/^\d+[.)]\s*/, '').trim())
    .filter((s) => s.length >= 8);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const seg of rawSegments) {
    const key = seg.toLowerCase().replace(/[?.!]+$/, '');
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(seg.endsWith('?') || rawSegments.length === 1 ? seg : `${seg}?`);
    }
  }

  return unique.length > 0 ? unique.slice(0, 8) : [cleaned];
}

export function classifyResearchQuestion(
  question: string,
  requestedDepth: ResearchDepth,
  mode: ResearchMode
): QuestionProfile {
  const lower = question.toLowerCase();
  const dimensions = extractQuestionDimensions(question);

  const hasMath =
    /\b(calculate|compute|equation|formula|derivative|integral|probability|variance|matrix|proof|theorem|solve|complexity|o\(|big[- ]?o|factorial|ratio|percentage|interest rate|npv|irr)\b/i.test(
      lower
    ) || /[\d.]+\s*[*+\-/^=]\s*[\d.]+/.test(question);

  const hasProgramming =
    /\b(typescript|javascript|python|rust|golang|java|c\+\+|react|node\.js|sql|postgres|sqlite|api|algorithm|compiler|kubernetes|docker|async|concurrency|memory leak|refactor|architecture|sdk)\b/i.test(
      lower
    );

  const hasComparative =
    /\b(vs\.?|versus|compare|comparison|trade[- ]?off|better than|pros and cons|benchmark against|differences between)\b/i.test(
      lower
    );

  const hasBusiness =
    /\b(market|revenue|tco|pricing|roi|valuation|adoption|enterprise|regulatory|compliance|supply chain|competitor|monetization|financial|capex|opex|margin)\b/i.test(
      lower
    );

  const hasScientific =
    /\b(clinical|trial|peer[- ]?reviewed|hypothesis|empirical|battery|quantum|genomics|physics|chemistry|biology|efficacy|toxicity|meta[- ]?analysis|methodology|dataset)\b/i.test(
      lower
    );

  const hasCurrentSignal =
    /\b(202[4-9]|203\d|latest|current|recent|today|now|roadmap|release|regulation|emerging|state of|trend)\b/i.test(
      lower
    );

  const hasMedical =
    /\b(medical|diagnosis|diagnose|treatment|medication|dosage|symptom|symptoms|clinical|disease|therapy|prescription|vaccine|surgery|health condition|side effects|patient)\b/i.test(
      lower
    );
  const hasLegal =
    /\b(legal advice|legal obligations?|legal liability|lawsuit|statute|statutory|litigation|contract law|jurisdiction|attorney|fiduciary|compliance obligations?|regulatory compliance|gdpr|hipaa|copyright|patent infringement|illegal|criminal)\b/i.test(
      lower
    );
  const hasFinancialAdvisory =
    /\b(investment advice|stock pick|portfolio allocation|retirement plan|tax advice|tax penalty|tax liability|mortgage rate|refinance|loan eligibility|etf|buy or sell|financial advice|wealth management|crypto investment)\b/i.test(
      lower
    );

  const highImpactDomain: QuestionProfile['highImpactDomain'] = hasMedical
    ? 'medical'
    : hasLegal
      ? 'legal'
      : hasFinancialAdvisory
        ? 'financial'
        : null;

  const matchedDomains = [
    hasMath,
    hasProgramming,
    hasComparative,
    hasBusiness,
    hasScientific,
  ].filter(Boolean).length;

  let category: QuestionCategory = 'analytical';
  if (matchedDomains >= 3 || (dimensions.length >= 3 && matchedDomains >= 2)) {
    category = 'multidisciplinary';
  } else if (hasMath && !hasBusiness) {
    category = 'mathematical';
  } else if (hasProgramming) {
    category = 'programming';
  } else if (hasComparative) {
    category = 'comparative';
  } else if (hasScientific) {
    category = mode === 'academic' ? 'academic' : 'technical';
  } else if (hasBusiness || mode === 'market') {
    category = 'business';
  } else if (mode === 'academic') {
    category = 'academic';
  } else if (
    dimensions.length === 1 &&
    question.length < 120 &&
    /^(what|who|when|where|which|define|is|how many|how much)\b/i.test(lower)
  ) {
    category = 'factual';
  } else if (/\b(how to|troubleshoot|implement|deploy|optimize|mitigate|solve)\b/i.test(lower)) {
    category = 'real_world';
  }

  let complexity: QuestionComplexity = 'moderate';
  if (dimensions.length >= 3 || question.length > 360) {
    complexity = 'multi_part';
  } else if (category === 'multidisciplinary' || requestedDepth === 'deep' || question.length > 210) {
    complexity = 'complex';
  } else if (
    category === 'factual' &&
    question.length < 120 &&
    !highImpactDomain
  ) {
    complexity = 'simple';
  }

  let recommendedDepth: ResearchDepth = requestedDepth;
  if (complexity === 'simple' && requestedDepth === 'quick') {
    recommendedDepth = 'quick';
  } else if (complexity === 'multi_part' && requestedDepth === 'standard') {
    recommendedDepth = 'deep';
  }

  const expectedEvidenceTypes: string[] = [];
  if (hasScientific || hasMedical || mode === 'academic') {
    expectedEvidenceTypes.push('peer-reviewed benchmarks', 'empirical datasets', 'methodological constraints');
  }
  if (hasBusiness || hasFinancialAdvisory || mode === 'market') {
    expectedEvidenceTypes.push('financial/adoption metrics', 'competitive comparisons', 'regulatory disclosures');
  }
  if (hasLegal) {
    expectedEvidenceTypes.push('primary statutory texts', 'official regulatory guidance', 'jurisdictional scope');
  }
  if (hasProgramming) {
    expectedEvidenceTypes.push('official documentation', 'complexity/latency benchmarks', 'implementation trade-offs');
  }
  if (hasMath) {
    expectedEvidenceTypes.push('exact formulas', 'stepwise deterministic derivation', 'edge-case verification');
  }
  if (expectedEvidenceTypes.length === 0) {
    expectedEvidenceTypes.push('independent authoritative sources', 'verifiable facts & dates', 'cross-source corroboration');
  }

  return {
    category,
    complexity,
    dimensions,
    requiresCurrentSources: hasCurrentSignal || hasBusiness || !hasMath || hasScientific || Boolean(highImpactDomain),
    requiresFormalReasoning: hasMath || hasProgramming || category === 'analytical',
    recommendedDepth,
    expectedEvidenceTypes,
    highImpactDomain,
  };
}

export function sanitizeSearchQuery(rawQuery: string, maxLen = 160): string {
  if (typeof rawQuery !== 'string') return '';
  const cleaned = rawQuery
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/^["'`•\-*\d.)\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  const sliced = cleaned.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(' ');
  return (lastSpace >= Math.floor(maxLen * 0.65) ? sliced.slice(0, lastSpace) : sliced).trim();
}

export function buildQuestionDigest(question: string, maxLen = 900): string {
  const cleaned = question.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  const headLen = Math.floor(maxLen * 0.72);
  const tailLen = maxLen - headLen - 22;
  return `${cleaned.slice(0, headLen).trim()} ... [trimmed] ... ${cleaned.slice(-Math.max(80, tailLen)).trim()}`;
}

export function normalizeQueryKey(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

function tokenJaccardSimilarity(aTokens: string[], bTokens: string[]): number {
  if (aTokens.length === 0 || bTokens.length === 0) return 0;
  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Removes exact duplicates and high-overlap near-duplicate search queries
 * (both against already-executed queries and within the same candidate batch),
 * while bounding query length so external search APIs never reject oversized strings.
 */
export function deduplicateSearchQueries(
  candidates: string[],
  alreadyExecuted: string[] = [],
  maxCount?: number
): string[] {
  const executedKeys = new Set(alreadyExecuted.map(normalizeQueryKey));
  const executedTokenLists = alreadyExecuted.map(tokenizeNormalized);

  const accepted: string[] = [];
  const acceptedKeys = new Set<string>();
  const acceptedTokenLists: string[][] = [];

  for (const raw of candidates) {
    const trimmed = sanitizeSearchQuery(raw, 160);
    if (trimmed.length < 3) continue;

    const key = normalizeQueryKey(trimmed);
    if (executedKeys.has(key) || acceptedKeys.has(key)) continue;

    const tokens = tokenizeNormalized(trimmed);
    const matchesExecuted =
      tokens.length >= 3 &&
      executedTokenLists.some((prev) => tokenJaccardSimilarity(tokens, prev) >= 0.80);
    if (matchesExecuted) continue;

    const matchesAccepted =
      tokens.length >= 3 &&
      acceptedTokenLists.some((prev) => tokenJaccardSimilarity(tokens, prev) >= 0.82);
    if (matchesAccepted) continue;

    accepted.push(trimmed);
    acceptedKeys.add(key);
    acceptedTokenLists.push(tokens);

    if (maxCount !== undefined && accepted.length >= maxCount) {
      break;
    }
  }

  return accepted;
}

/**
 * Safe recursive-descent arithmetic expression evaluator (no eval/Function).
 * Supports +, -, *, /, %, ^, and parentheses for verifying quantitative expressions.
 */
export function evaluateSafeArithmeticExpression(rawExpr: string): number | null {
  const cleaned = rawExpr.replace(/,/g, '').trim();
  if (!cleaned || cleaned.length > 120 || !/^[0-9.+\-*/%^()\s]+$/.test(cleaned)) {
    return null;
  }

  let pos = 0;
  const skipWs = () => {
    while (pos < cleaned.length && /\s/.test(cleaned[pos])) pos += 1;
  };

  const parseExpr = (): number => {
    let val = parseTerm();
    while (true) {
      skipWs();
      if (cleaned[pos] === '+') {
        pos += 1;
        val += parseTerm();
      } else if (cleaned[pos] === '-') {
        pos += 1;
        val -= parseTerm();
      } else {
        break;
      }
    }
    return val;
  };

  const parseTerm = (): number => {
    let val = parsePower();
    while (true) {
      skipWs();
      if (cleaned[pos] === '*') {
        pos += 1;
        val *= parsePower();
      } else if (cleaned[pos] === '/') {
        pos += 1;
        const denom = parsePower();
        if (denom === 0) throw new Error('Division by zero');
        val /= denom;
      } else if (cleaned[pos] === '%') {
        pos += 1;
        const mod = parsePower();
        if (mod === 0) throw new Error('Modulo by zero');
        val %= mod;
      } else {
        break;
      }
    }
    return val;
  };

  const parsePower = (): number => {
    const base = parseFactor();
    skipWs();
    if (cleaned[pos] === '^') {
      pos += 1;
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseFactor = (): number => {
    skipWs();
    if (cleaned[pos] === '+') {
      pos += 1;
      return parseFactor();
    }
    if (cleaned[pos] === '-') {
      pos += 1;
      return -parseFactor();
    }
    if (cleaned[pos] === '(') {
      pos += 1;
      const inner = parseExpr();
      skipWs();
      if (cleaned[pos] !== ')') throw new Error('Unmatched parenthesis');
      pos += 1;
      return inner;
    }
    const start = pos;
    let seenDot = false;
    while (pos < cleaned.length && (/[0-9]/.test(cleaned[pos]) || (!seenDot && cleaned[pos] === '.'))) {
      if (cleaned[pos] === '.') seenDot = true;
      pos += 1;
    }
    if (pos === start) throw new Error('Expected number');
    const num = Number(cleaned.slice(start, pos));
    if (!Number.isFinite(num)) throw new Error('Invalid number');
    return num;
  };

  try {
    const result = parseExpr();
    skipWs();
    if (pos !== cleaned.length || !Number.isFinite(result)) {
      return null;
    }
    return Math.round(result * 1e9) / 1e9;
  } catch {
    return null;
  }
}

export function extractVerifiableCalculations(question: string): Array<{ expression: string; result: number }> {
  const matches =
    question.match(
      /(?:(?:\(\s*)*-?\d[\d,]*(?:\.\d+)?(?:\s*\))*\s*[+\-*/^%]\s*)+(?:\(\s*)*-?\d[\d,]*(?:\.\d+)?(?:\s*\))*/g
    ) || [];
  const out: Array<{ expression: string; result: number }> = [];
  const seen = new Set<string>();
  for (const raw of matches) {
    const expr = raw.trim();
    if (seen.has(expr) || /^\d{4}-\d{1,2}-\d{1,2}$/.test(expr)) continue;
    const result = evaluateSafeArithmeticExpression(expr);
    if (result !== null) {
      seen.add(expr);
      out.push({ expression: expr, result });
    }
  }
  return out.slice(0, 6);
}

export interface ConsistencyAuditResult {
  coveredSubQuestions: string[];
  uncoveredSubQuestions: string[];
  distinctSourceDomains: number;
  verifiedClaimCount: number;
  partiallyVerifiedClaimCount: number;
  unverifiedOrContradictedCount: number;
  unresolvedContradictionCount: number;
  consistencyIssues: string[];
}

export function auditCrossAgentConsistency(params: {
  question: string;
  plan?: ResearchPlan | null;
  evidence?: CollectedEvidence | null;
  analysis?: AnalysisOutput | null;
  verification?: VerificationOutput | null;
  critic?: CriticOutput | null;
}): ConsistencyAuditResult {
  const subQuestions = params.plan?.subQuestions ?? [];
  const sources: SourceDocument[] = params.evidence?.sources ?? [];
  const distinctSourceDomains = new Set(sources.map((s) => s.domain.toLowerCase())).size;

  const evidenceCorpusParts = [
    ...(params.evidence?.extractedFacts.map((f) => `${f.associatedSubQuestion || ''} ${f.fact}`) ?? []),
    ...(params.analysis?.importantInsights ?? []),
    ...(params.analysis?.crossSourceComparisons.map((c) => `${c.topic} ${c.consensus} ${c.divergences}`) ?? []),
    ...(params.verification?.claimChecks.map((c) => c.claim) ?? []),
  ];
  const corpusTokens = new Set(tokenizeNormalized(evidenceCorpusParts.join(' ')));

  const coveredSubQuestions: string[] = [];
  const uncoveredSubQuestions: string[] = [];

  for (const sq of subQuestions) {
    const tokens = tokenizeNormalized(sq);
    if (tokens.length === 0) {
      coveredSubQuestions.push(sq);
      continue;
    }
    let hits = 0;
    for (const tok of tokens) {
      if (corpusTokens.has(tok)) hits += 1;
    }
    const coverageRatio = hits / tokens.length;
    if (coverageRatio >= 0.35 || hits >= 2) {
      coveredSubQuestions.push(sq);
    } else {
      uncoveredSubQuestions.push(sq);
    }
  }

  const claimChecks: ClaimVerification[] = params.verification?.claimChecks ?? [];
  const verifiedClaimCount = claimChecks.filter((c) => c.verdict === 'Verified').length;
  const partiallyVerifiedClaimCount = claimChecks.filter(
    (c) => c.verdict === 'Partially Verified'
  ).length;
  const unverifiedOrContradictedCount = claimChecks.filter(
    (c) =>
      c.verdict === 'Contradicted' ||
      c.verdict === 'Unverifiable' ||
      c.verdict === 'Unverified' ||
      c.verdict === 'Needs Review'
  ).length;

  const contradictions: ContradictoryFinding[] =
    params.verification?.contradictoryFindings ?? [];
  const unresolvedContradictionCount = contradictions.filter(
    (c) => (c.resolutionStatus ?? 'unresolved') === 'unresolved'
  ).length;

  const consistencyIssues: string[] = [];
  if (uncoveredSubQuestions.length > 0 && params.analysis) {
    consistencyIssues.push(
      `${uncoveredSubQuestions.length} planned sub-question(s) had sparse coverage in analysis/facts.`
    );
  }

  // Detect Analysis vs Verification disagreements & unsupported/out-of-range citation indices
  if (params.analysis && params.verification) {
    const validIndexSet = new Set(sources.map((s) => s.index));
    const invalidAnalysisIndices = new Set<number>();
    for (const comp of params.analysis.crossSourceComparisons) {
      for (const idx of comp.sourceIndices || []) {
        if (!validIndexSet.has(idx)) invalidAnalysisIndices.add(idx);
      }
    }
    for (const evi of params.analysis.evidenceVsInterpretation) {
      for (const idx of evi.sourceIndices || []) {
        if (!validIndexSet.has(idx)) invalidAnalysisIndices.add(idx);
      }
    }
    if (invalidAnalysisIndices.size > 0) {
      consistencyIssues.push(
        `Analysis cited out-of-range source index(es) #${Array.from(invalidAnalysisIndices).join(', #')} not present in retrieved evidence.`
      );
    }

    const disputedClaims = claimChecks.filter(
      (c) =>
        c.verdict === 'Contradicted' ||
        c.verdict === 'Unverifiable' ||
        c.verdict === 'Unverified'
    );
    const analysisStatements = [
      ...params.analysis.importantInsights,
      ...params.analysis.evidenceVsInterpretation.map((e) => e.claim),
    ];
    for (const disputed of disputedClaims) {
      const disputedTokens = tokenizeNormalized(disputed.claim);
      if (disputedTokens.length === 0) continue;
      for (const stmt of analysisStatements) {
        const stmtTokens = new Set(tokenizeNormalized(stmt));
        let overlap = 0;
        for (const tok of disputedTokens) {
          if (stmtTokens.has(tok)) overlap += 1;
        }
        const ratio = disputedTokens.length > 0 ? overlap / disputedTokens.length : 0;
        if (overlap >= 3 || ratio >= 0.55) {
          consistencyIssues.push(
            `Analysis/Verification disagreement: Analysis statement "${stmt.slice(0, 95)}" was flagged ${disputed.verdict} by Verification ("${disputed.rationale.slice(0, 95)}").`
          );
          break;
        }
      }
    }
  }

  if (
    unresolvedContradictionCount > 0 &&
    params.critic &&
    params.critic.completenessAssessment === 'Sufficient'
  ) {
    consistencyIssues.push(
      'Critic completeness marked Sufficient despite unresolved contradiction(s).'
    );
  }

  return {
    coveredSubQuestions,
    uncoveredSubQuestions,
    distinctSourceDomains,
    verifiedClaimCount,
    partiallyVerifiedClaimCount,
    unverifiedOrContradictedCount,
    unresolvedContradictionCount,
    consistencyIssues,
  };
}

export function buildSharedResearchContextSummary(params: {
  question: string;
  plan: ResearchPlan;
  evidence: CollectedEvidence;
  analysis?: AnalysisOutput | null;
  verification?: VerificationOutput | null;
  critic?: CriticOutput | null;
}): string {
  const profile = params.plan.questionProfile;
  const audit = auditCrossAgentConsistency(params);

  const lines: string[] = [
    `SHARED CONTEXT (${profile ? `${profile.category} · ${profile.complexity}` : 'standard'}):`,
    `- Core Objective: ${params.plan.objective}`,
    `- Sub-Questions (${params.plan.subQuestions.length}): ${params.plan.subQuestions.map((q, i) => `Q${i + 1}: ${q}`).join(' | ')}`,
    `- Retrieved Evidence: ${params.evidence.sources.length} source(s) across ${audit.distinctSourceDomains} domain(s), ${params.evidence.extractedFacts.length} extracted fact(s).`,
  ];

  if (audit.uncoveredSubQuestions.length > 0) {
    lines.push(
      `- Uncovered Sub-Questions Needing Attention: ${audit.uncoveredSubQuestions.join(' | ')}`
    );
  }
  if (params.verification) {
    lines.push(
      `- Verification Audit: ${audit.verifiedClaimCount} Verified, ${audit.partiallyVerifiedClaimCount} Partially Verified, ${audit.unverifiedOrContradictedCount} Needs Review/Contradicted/Unverified, ${audit.unresolvedContradictionCount} unresolved contradiction(s).`
    );
  }
  if (params.critic) {
    lines.push(
      `- Critic Gate: ${params.critic.completenessAssessment} — ${params.critic.evidenceQualitySummary}`
    );
  }
  return lines.join('\n');
}
