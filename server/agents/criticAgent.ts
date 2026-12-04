import { ThinkingLevel, Type } from '@google/genai';
import { generateStructuredJson } from '../services/geminiClient.ts';
import {
  auditCrossAgentConsistency,
  buildQuestionDigest,
  deduplicateSearchQueries,
} from '../orchestration/researchContext.ts';
import type {
  AnalysisOutput,
  ClaimVerification,
  CollectedEvidence,
  CriticOutput,
  QuestionProfile,
  ResearchDepth,
  ResearchPlan,
  VerificationOutput,
} from '../../src/types/research.ts';

function cleanStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed.length > 0 && !seen.has(trimmed.toLowerCase())) {
        seen.add(trimmed.toLowerCase());
        out.push(trimmed);
      }
    }
  }
  return out;
}

function claimAuditPriority(claim: ClaimVerification): number {
  switch (claim.verdict) {
    case 'Contradicted':
      return 0;
    case 'Needs Review':
      return 1;
    case 'Unverifiable':
    case 'Unverified':
      return 2;
    case 'Partially Verified':
      return 3;
    case 'Verified':
    default:
      return 4;
  }
}

function synthesizeTargetedFollowUpQueries(params: {
  question: string;
  queriesExecuted: string[];
  unresolvedContradictions: VerificationOutput['contradictoryFindings'];
  gapClaims: ClaimVerification[];
  partiallyVerifiedClaims: ClaimVerification[];
  unansweredSubQuestions: string[];
}): string[] {
  const candidates: string[] = [];

  for (const conflict of params.unresolvedContradictions.slice(0, 2)) {
    const cleanTopic = conflict.topic.replace(/\([^)]*\)/g, '').trim().slice(0, 65);
    if (cleanTopic) {
      candidates.push(`${cleanTopic} primary empirical benchmark`);
    }
  }

  for (const subQ of params.unansweredSubQuestions.slice(0, 2)) {
    const trimmed = subQ.replace(/[?]+$/, '').trim().slice(0, 75);
    if (trimmed.length >= 10) {
      candidates.push(trimmed);
    }
  }

  for (const claim of [...params.gapClaims, ...params.partiallyVerifiedClaims].slice(0, 2)) {
    const words = claim.claim
      .replace(/[^a-zA-Z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4)
      .slice(0, 6)
      .join(' ');
    if (words.length >= 10) {
      candidates.push(`${words} official technical data`);
    }
  }

  return deduplicateSearchQueries(candidates, params.queriesExecuted, 3);
}

export async function runCriticAgent(params: {
  question: string;
  depth: ResearchDepth;
  currentCycle: number;
  maxCycles: number;
  plan: ResearchPlan;
  evidence: CollectedEvidence;
  analysis: AnalysisOutput;
  verification: VerificationOutput;
  questionProfile?: QuestionProfile;
  timeoutMs?: number;
  signal?: AbortSignal;
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
  generateJsonFn?: typeof generateStructuredJson;
}): Promise<CriticOutput> {
  const generateJson = params.generateJsonFn ?? generateStructuredJson;
  const canRecommendCycle = params.currentCycle < params.maxCycles;
  const profile = params.questionProfile ?? params.plan.questionProfile;

  const consistencyAudit = auditCrossAgentConsistency({
    question: params.question,
    plan: params.plan,
    evidence: params.evidence,
    analysis: params.analysis,
    verification: params.verification,
  });

  const subQuestionsText = params.plan.subQuestions
    .slice(0, 5)
    .map((q, i) => `${i + 1}. ${q.slice(0, 110)}`)
    .join('\n');

  const compactSubQuestionsText = params.plan.subQuestions
    .slice(0, 4)
    .map((q, i) => `${i + 1}. ${q.slice(0, 85)}`)
    .join('\n');

  const queriesExecutedBounded = params.evidence.queriesExecuted
    .slice(0, 6)
    .map((q) => q.slice(0, 75))
    .join(' | ');

  const compactQueriesBounded = params.evidence.queriesExecuted
    .slice(0, 4)
    .map((q) => q.slice(0, 65))
    .join(' | ');

  const prioritizedClaims = [...params.verification.claimChecks]
    .sort((a, b) => claimAuditPriority(a) - claimAuditPriority(b));

  const verificationSummary = prioritizedClaims
    .slice(0, 6)
    .map((c) => {
      const supp = c.supportingSourceIndices.length
        ? c.supportingSourceIndices.slice(0, 4).map((idx) => `#${idx}`).join(',')
        : 'none';
      const conflicts =
        c.conflictingSourceIndices && c.conflictingSourceIndices.length
          ? ` | conf:${c.conflictingSourceIndices.slice(0, 3).map((idx) => `#${idx}`).join(',')}`
          : '';
      return `- [${c.verdict}] ${c.claim.slice(0, 95)} (supp:${supp}${conflicts}) — ${c.rationale.slice(0, 80)}`;
    })
    .join('\n');

  const contradictionsSummary =
    params.verification.contradictoryFindings.length > 0
      ? params.verification.contradictoryFindings
          .slice(0, 4)
          .map((c) => {
            const posASrcs = (c.positionASourceIndices || []).slice(0, 3).map((i) => `#${i}`).join(',') || 'unspecified';
            const posBSrcs = (c.positionBSourceIndices || []).slice(0, 3).map((i) => `#${i}`).join(',') || 'unspecified';
            return `- ${c.topic.slice(0, 75)} [${c.resolutionStatus || 'unresolved'}]: A(${posASrcs}) "${c.positionA.slice(0, 85)}" vs B(${posBSrcs}) "${c.positionB.slice(0, 85)}" | ${c.assessment.slice(0, 85)}`;
          })
          .join('\n')
      : 'None recorded';

  const compactContradictionsSummary =
    params.verification.contradictoryFindings.length > 0
      ? params.verification.contradictoryFindings
          .slice(0, 3)
          .map((c) => {
            const posASrcs = (c.positionASourceIndices || []).slice(0, 2).map((i) => `#${i}`).join(',') || '?';
            const posBSrcs = (c.positionBSourceIndices || []).slice(0, 2).map((i) => `#${i}`).join(',') || '?';
            return `- ${c.topic.slice(0, 70)} [${c.resolutionStatus || 'unresolved'}]: A(${posASrcs})=${c.positionA.slice(0, 65)} | B(${posBSrcs})=${c.positionB.slice(0, 65)}`;
          })
          .join('\n')
      : 'None';

  const urlChecks = params.verification.urlChecks || [];
  const accessibleUrls = urlChecks.filter((u) => u.accessible);
  const sourceMap = new Map(params.evidence.sources.map((s) => [s.index, s]));
  const unreachableUrls = urlChecks.filter((u) => {
    if (u.accessible) return false;
    const src = sourceMap.get(u.sourceIndex);
    if (src?.retrievalStatus === 'retrieved' && (u.httpStatus === 403 || u.httpStatus === 429)) {
      return false;
    }
    return true;
  });

  const urlCheckSummary =
    urlChecks.length > 0
      ? `${accessibleUrls.length}/${urlChecks.length} accessible${
          unreachableUrls.length > 0
            ? `; unreachable: ${unreachableUrls
                .slice(0, 3)
                .map((u) => `#${u.sourceIndex}`)
                .join(', ')}`
            : ''
        }`
      : 'Not probed';

  const fullRetrievedCount = params.evidence.sources.filter(
    (s) => !s.retrievalStatus || s.retrievalStatus === 'retrieved'
  ).length;
  const snippetOnlyCount = params.evidence.sources.filter(
    (s) => s.retrievalStatus === 'snippet_only' || s.retrievalStatus === 'fallback_api'
  ).length;

  const uniqueDomains = Array.from(new Set(params.evidence.sources.map((s) => s.domain)));
  const analysisUncertaintiesBounded =
    (params.analysis.uncertainties || [])
      .slice(0, 3)
      .map((u) => u.slice(0, 80))
      .join('; ') || 'None';

  const flaggedSummary =
    params.verification.flaggedUnreliableClaims
      .slice(0, 3)
      .map((f) => f.slice(0, 95))
      .join('\n') || 'None';

  const partiallyVerifiedClaims = params.verification.claimChecks.filter(
    (c) => c.verdict === 'Partially Verified'
  );
  const partiallyVerifiedNote =
    partiallyVerifiedClaims.length > 0
      ? partiallyVerifiedClaims
          .slice(0, 3)
          .map((c) => `- ${c.claim.slice(0, 85)} (${c.rationale.slice(0, 65)})`)
          .join('\n')
      : 'None';

  const profileLine = profile
    ? `Question Profile: ${profile.category} · ${profile.complexity} (${params.depth})`
    : `Depth: ${params.depth}`;

  const systemInstruction = `You are Agent 05: Critic Agent in NexusAI (cycle ${params.currentCycle}/${params.maxCycles}).
Audit completeness, reasoning quality, potential hallucinations or unsupported extrapolations, cross-agent consistency, source diversity (${uniqueDomains.length} domains / ${params.evidence.sources.length} sources; ${fullRetrievedCount} retrieved, ${snippetOnlyCount} snippet/fallback), URL reachability, every Partially Verified claim, and every unresolved contradiction.

RULES:
1. Evaluate unresolved contradictions with BOTH sides named in criticalInconsistencies. Separate genuine conflicts (unresolved) from scope differences (scope_dependent).
2. Output "Needs Refinement" ONLY for real defects: uncovered core sub-questions, Contradicted/Unverifiable/Needs Review core claims, potential hallucinations or unsupported extrapolations, unresolved contradictions, or all-snippet/unreachable evidence. Output "Sufficient" when evidence cleanly answers the question without unresolved defects.
3. For every Partially Verified claim, evaluate what corroborating primary evidence would strengthen it in improvementSuggestions or missingInformation.
4. Any followUpQueries must be targeted for missing evidence and must NOT duplicate QUERIES ALREADY EXECUTED.
5. Be concise: 1-2 crisp sentences per summary string; 1-3 short bullets (<=20 words) per array.
${
  canRecommendCycle
    ? '6. Set needsAdditionalResearch=true only if 1-2 targeted followUpQueries can resolve an actual gap within remaining cycles.'
    : '6. Max cycle reached: set needsAdditionalResearch=false and document caveats clearly.'
}`;

  const compactSystemInstruction = `Critic Agent (cycle ${params.currentCycle}/${params.maxCycles}). Evaluate completeness ("Sufficient" vs "Needs Refinement"), reasoning quality, potential hallucinations/unsupported claims, every Partially Verified claim, conflicting positions, source/URL quality, and specific non-duplicate followUpQueries (${canRecommendCycle ? 'needsAdditionalResearch=true only for major resolvable gaps' : 'max cycles reached, set needsAdditionalResearch=false'}). Return concise JSON (1 sentence summaries; max 3 short items per array).`;

  const prompt = `Question: "${buildQuestionDigest(params.question, 360)}" | ${profileLine}
Source Mix: ${uniqueDomains.length} domains (${uniqueDomains.slice(0, 8).join(', ')}) | ${fullRetrievedCount} retrieved, ${snippetOnlyCount} snippet/fallback | URLs: ${urlCheckSummary}
Audit Stats: ${consistencyAudit.verifiedClaimCount} Verified, ${consistencyAudit.partiallyVerifiedClaimCount} Partially Verified, ${consistencyAudit.unverifiedOrContradictedCount} Contradicted/Unverified/Review, ${consistencyAudit.unresolvedContradictionCount} unresolved conflicts.

SUB-QUESTIONS:
${subQuestionsText}

QUERIES ALREADY EXECUTED:
${queriesExecutedBounded}

VERIFICATION CLAIM AUDIT:
${verificationSummary}

PARTIALLY VERIFIED CLAIMS TO EVALUATE:
${partiallyVerifiedNote}

CONTRADICTORY FINDINGS:
${contradictionsSummary}

FLAGGED NOTICES & ANALYSIS UNCERTAINTIES:
${flaggedSummary}
Uncertainties: ${analysisUncertaintiesBounded}

Return crisp JSON evaluation.`;

  const compactPrompt = `Q: "${buildQuestionDigest(params.question, 240)}" (${params.depth}, cycle ${params.currentCycle}/${params.maxCycles})
Sources: ${uniqueDomains.length} domains | ${fullRetrievedCount} retrieved, ${snippetOnlyCount} snippet | URLs: ${accessibleUrls.length}/${urlChecks.length} ok
SUB-QUESTIONS:
${compactSubQuestionsText}
EXECUTED: ${compactQueriesBounded}
CLAIMS:
${prioritizedClaims.slice(0, 5).map((c) => `[${c.verdict}] ${c.claim.slice(0, 85)}`).join('\n')}
CONTRADICTIONS:
${compactContradictionsSummary}
Return concise JSON evaluation.`;

  const compactResponseSchema: Record<string, unknown> = {
    type: Type.OBJECT,
    properties: {
      completenessAssessment: {
        type: Type.STRING,
        enum: ['Sufficient', 'Needs Refinement'],
      },
      evidenceQualitySummary: { type: Type.STRING },
      unansweredSubQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
      criticalInconsistencies: { type: Type.ARRAY, items: { type: Type.STRING } },
      reasoningGaps: { type: Type.ARRAY, items: { type: Type.STRING } },
      needsAdditionalResearch: { type: Type.BOOLEAN },
      followUpQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
      improvementSuggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: [
      'completenessAssessment',
      'evidenceQualitySummary',
      'unansweredSubQuestions',
      'criticalInconsistencies',
      'needsAdditionalResearch',
      'followUpQueries',
      'improvementSuggestions',
    ],
  };

  const raw = await generateJson<CriticOutput>({
    label: 'Critic Agent',
    stage: 'critic',
    thinkingLevel: ThinkingLevel.LOW,
    timeoutMs: params.timeoutMs,
    signal: params.signal,
    onRetry: params.onRetry,
    systemInstruction,
    compactSystemInstruction,
    prompt,
    compactPrompt,
    compactResponseSchema,
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        completenessAssessment: {
          type: Type.STRING,
          enum: ['Sufficient', 'Needs Refinement'],
        },
        evidenceQualitySummary: { type: Type.STRING },
        sourceDiversityAssessment: { type: Type.STRING },
        unansweredSubQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
        criticalInconsistencies: { type: Type.ARRAY, items: { type: Type.STRING } },
        reasoningGaps: { type: Type.ARRAY, items: { type: Type.STRING } },
        missingInformation: { type: Type.ARRAY, items: { type: Type.STRING } },
        needsAdditionalResearch: { type: Type.BOOLEAN },
        followUpQueries: { type: Type.ARRAY, items: { type: Type.STRING } },
        improvementSuggestions: { type: Type.ARRAY, items: { type: Type.STRING } },
        finalQualityAssessment: { type: Type.STRING },
      },
      required: [
        'completenessAssessment',
        'evidenceQualitySummary',
        'unansweredSubQuestions',
        'criticalInconsistencies',
        'reasoningGaps',
        'needsAdditionalResearch',
        'followUpQueries',
        'improvementSuggestions',
      ],
    },
  });

  if (
    !raw ||
    (raw.completenessAssessment !== 'Sufficient' && raw.completenessAssessment !== 'Needs Refinement') ||
    typeof raw.evidenceQualitySummary !== 'string' ||
    raw.evidenceQualitySummary.trim().length === 0
  ) {
    throw new Error('Critic Agent returned an incomplete quality assessment.');
  }

  let followUpQueries = deduplicateSearchQueries(
    cleanStringList(raw.followUpQueries),
    params.evidence.queriesExecuted,
    4
  );

  const unansweredSubQuestions = cleanStringList(raw.unansweredSubQuestions);
  const criticalInconsistencies = cleanStringList(raw.criticalInconsistencies);
  const reasoningGaps = cleanStringList(raw.reasoningGaps);
  const missingInformation = cleanStringList(raw.missingInformation);
  const improvementSuggestions = cleanStringList(raw.improvementSuggestions);

  // Surface deterministic cross-agent consistency issues (uncovered sub-questions, Analysis vs Verification disagreements, out-of-range citations)
  for (const issue of consistencyAudit.consistencyIssues) {
    const key = issue.slice(0, 32).toLowerCase();
    if (/disagreement|out-of-range|contradiction/i.test(issue)) {
      if (!criticalInconsistencies.some((c) => c.toLowerCase().includes(key))) {
        criticalInconsistencies.push(issue);
      }
    } else if (!reasoningGaps.some((g) => g.toLowerCase().includes(key))) {
      reasoningGaps.push(issue);
    }
  }

  // Ensure every unresolved contradiction from Verification is explicitly captured in criticalInconsistencies & actionable suggestions
  const unresolvedContradictions = params.verification.contradictoryFindings.filter(
    (c) => (c.resolutionStatus || 'unresolved') === 'unresolved'
  );
  for (const conflict of unresolvedContradictions) {
    const posASrcs = (conflict.positionASourceIndices || []).map((i) => `#${i}`).join(', ') || 'unspecified';
    const posBSrcs = (conflict.positionBSourceIndices || []).map((i) => `#${i}`).join(', ') || 'unspecified';
    const topicLower = conflict.topic.toLowerCase();
    if (!criticalInconsistencies.some((item) => item.toLowerCase().includes(topicLower))) {
      criticalInconsistencies.push(
        `${conflict.topic}: Conflicting evidence between Sources ${posASrcs} ("${conflict.positionA}") and Sources ${posBSrcs} ("${conflict.positionB}") — ${conflict.assessment}`
      );
    }
    if (!improvementSuggestions.some((item) => item.toLowerCase().includes(topicLower))) {
      improvementSuggestions.push(
        `Reconcile conflicting claims on "${conflict.topic}" by inspecting full-text methodology/scope across Sources ${posASrcs} vs ${posBSrcs}.`
      );
    }
  }

  const contradictedOrUnverifiableClaims = params.verification.claimChecks.filter(
    (c) =>
      c.verdict === 'Contradicted' ||
      c.verdict === 'Unverifiable' ||
      c.verdict === 'Unverified'
  );
  const needsReviewClaims = params.verification.claimChecks.filter(
    (c) => c.verdict === 'Needs Review'
  );

  // Ensure every Partially Verified claim receives explicit evaluation feedback
  for (const partialClaim of partiallyVerifiedClaims.slice(0, 4)) {
    const claimKey = partialClaim.claim.slice(0, 28).toLowerCase();
    const alreadyEvaluated =
      missingInformation.some((m) => m.toLowerCase().includes(claimKey)) ||
      improvementSuggestions.some((s) => s.toLowerCase().includes(claimKey)) ||
      reasoningGaps.some((g) => g.toLowerCase().includes(claimKey));
    if (!alreadyEvaluated) {
      missingInformation.push(
        `Independent multi-domain corroboration for partially verified claim: "${partialClaim.claim.slice(0, 120)}".`
      );
    }
  }

  if (profile?.highImpactDomain) {
    const hasCaveatSuggestion = improvementSuggestions.some((s) =>
      /professional|qualified|clinical|legal|financial|advis|disclaimer/i.test(s)
    );
    if (!hasCaveatSuggestion) {
      improvementSuggestions.push(
        `Include explicit ${profile.highImpactDomain} disclaimer advising qualified professional consultation before high-stakes decisions.`
      );
    }
  }

  const allSourcesSnippetOrFallback =
    params.evidence.sources.length > 0 && snippetOnlyCount === params.evidence.sources.length;

  if (allSourcesSnippetOrFallback) {
    const hasSnippetSuggestion = improvementSuggestions.some((s) =>
      /snippet|full-text|primary/i.test(s)
    );
    if (!hasSnippetSuggestion) {
      improvementSuggestions.push(
        'Retrieve full primary documents (peer-reviewed PDFs or official filings) because all current sources are snippet-only or fallback API extracts.'
      );
    }
  }

  if (unreachableUrls.length > 0) {
    const hasReachabilitySuggestion = improvementSuggestions.some((s) =>
      /unreachable|http|broken|link|archived|verify/i.test(s)
    );
    if (!hasReachabilitySuggestion) {
      improvementSuggestions.push(
        `Replace or verify ${unreachableUrls.length} unreachable citation(s) (${unreachableUrls
          .slice(0, 3)
          .map((u) => `#${u.sourceIndex}`)
          .join(', ')}) against stable primary mirrors or DOI/official URLs.`
      );
    }
  }

  if (improvementSuggestions.length === 0) {
    improvementSuggestions.push(
      needsReviewClaims.length > 0
        ? `Confirm ${needsReviewClaims.length} "Needs Review" claim(s) against full-text primary disclosures prior to operational decisions.`
        : partiallyVerifiedClaims.length > 0
          ? `Seek independent cross-domain corroboration for ${partiallyVerifiedClaims.length} partially verified claim(s).`
          : 'Preserve exact source indices and publication dates when quoting empirical benchmarks.'
    );
  }

  // Synthesize targeted non-duplicate follow-up queries whenever cycle budget permits and critical evidence gaps remain
  if (
    canRecommendCycle &&
    followUpQueries.length === 0 &&
    (unresolvedContradictions.length > 0 ||
      contradictedOrUnverifiableClaims.length > 0 ||
      needsReviewClaims.length > 0 ||
      unansweredSubQuestions.length > 0)
  ) {
    followUpQueries = synthesizeTargetedFollowUpQueries({
      question: params.question,
      queriesExecuted: params.evidence.queriesExecuted,
      unresolvedContradictions,
      gapClaims: [...contradictedOrUnverifiableClaims, ...needsReviewClaims],
      partiallyVerifiedClaims,
      unansweredSubQuestions,
    });
  }

  // Consistency enforcement: do not label incomplete/contradicted/all-snippet evidence as "Sufficient"
  let completenessAssessment: CriticOutput['completenessAssessment'] = raw.completenessAssessment;
  if (
    completenessAssessment === 'Sufficient' &&
    (unresolvedContradictions.length > 0 ||
      contradictedOrUnverifiableClaims.length > 0 ||
      unansweredSubQuestions.length > 0 ||
      allSourcesSnippetOrFallback)
  ) {
    completenessAssessment = 'Needs Refinement';
  }

  const needsAdditionalResearch =
    canRecommendCycle &&
    followUpQueries.length > 0 &&
    Boolean(
      raw.needsAdditionalResearch ||
        unresolvedContradictions.length > 0 ||
        contradictedOrUnverifiableClaims.length > 0 ||
        unansweredSubQuestions.length > 0
    );

  return {
    completenessAssessment,
    evidenceQualitySummary: raw.evidenceQualitySummary.trim(),
    sourceDiversityAssessment:
      (raw.sourceDiversityAssessment || '').trim() ||
      `${uniqueDomains.length} distinct domains sampled across ${params.evidence.sources.length} sources (${fullRetrievedCount} retrieved, ${snippetOnlyCount} snippet/fallback).`,
    unansweredSubQuestions,
    criticalInconsistencies,
    reasoningGaps,
    missingInformation,
    needsAdditionalResearch,
    followUpQueries,
    improvementSuggestions,
    finalQualityAssessment:
      (raw.finalQualityAssessment || '').trim() ||
      `${completenessAssessment}: ${raw.evidenceQualitySummary.trim()}`,
  };
}

