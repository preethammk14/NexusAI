import { ThinkingLevel, Type } from '@google/genai';
import { generateStructuredJson } from '../services/geminiClient.ts';
import {
  buildQuestionDigest,
  buildSharedResearchContextSummary,
  extractVerifiableCalculations,
} from '../orchestration/researchContext.ts';
import type {
  AnalysisOutput,
  CollectedEvidence,
  CriticOutput,
  ReportReference,
  ResearchDepth,
  ResearchMode,
  ResearchPlan,
  ResearchReport,
  VerificationOutput,
} from '../../src/types/research.ts';

interface RawReportBody {
  title: string;
  executiveSummary: string;
  methodology: string;
  keyFindings: Array<{
    heading: string;
    summary: string;
    supportingEvidence: string;
    citationIndices: number[];
  }>;
  technicalAnalysis: string;
  comparativeAnalysis: string;
  supportingEvidenceOverview: string;
  contradictoryFindings: string[];
  uncertainties: string[];
  analysisAndInsights: string[];
  verificationResultsSummary: string;
  limitations: string[];
  researchGaps: string[];
  criticalAssessment: string;
  conclusion: string;
  recommendations: string[];
}

function cleanStringArray(value: unknown): string[] {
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

function buildMarkdownReport(
  body: RawReportBody,
  references: ReportReference[],
  meta: {
    question: string;
    depth: ResearchDepth;
    mode: ResearchMode;
    cycles: number;
    generatedAt: string;
    confidenceLevel: 'High' | 'Moderate' | 'Low';
    confidenceRationale: string;
    agentContributions: string[];
  }
): string {
  const lines: string[] = [];
  lines.push(`# ${body.title}`);
  lines.push('');
  lines.push('## Research Question');
  lines.push(meta.question);
  lines.push('');
  lines.push(
    `> **Configuration:** ${meta.depth} depth · ${meta.mode} mode · ${meta.cycles} orchestration cycle(s) · **Confidence:** ${meta.confidenceLevel} · Generated ${meta.generatedAt}`
  );
  lines.push('');
  lines.push('## Executive Summary');
  lines.push(body.executiveSummary);
  lines.push('');
  lines.push('## Research Methodology');
  lines.push(body.methodology);
  lines.push('');
  lines.push('## Individual Agent Contributions');
  for (const contribution of meta.agentContributions) {
    lines.push(`- ${contribution}`);
  }
  lines.push('');
  lines.push('## Research Findings');
  for (const finding of body.keyFindings) {
    const cites = finding.citationIndices.length
      ? ` [${finding.citationIndices.map((i) => `#${i}`).join(', ')}]`
      : '';
    lines.push(`### ${finding.heading}${cites}`);
    lines.push(finding.summary);
    lines.push('');
    lines.push(`**Supporting Evidence:** ${finding.supportingEvidence}`);
    lines.push('');
  }
  lines.push('## Technical Analysis');
  lines.push(body.technicalAnalysis);
  lines.push('');
  lines.push('## Comparative Analysis');
  lines.push(body.comparativeAnalysis);
  lines.push('');
  lines.push('## Verified Evidence');
  lines.push(body.supportingEvidenceOverview);
  lines.push('');
  lines.push(body.verificationResultsSummary);
  lines.push('');
  for (const insight of body.analysisAndInsights) {
    lines.push(`- ${insight}`);
  }
  lines.push('');
  lines.push('## Contradictions and Uncertainties');
  if (body.contradictoryFindings.length === 0 && body.uncertainties.length === 0) {
    lines.push('- No direct empirical contradictions or major uncertainties were recorded.');
  } else {
    for (const item of body.contradictoryFindings) {
      lines.push(`- **Contradiction:** ${item}`);
    }
    for (const unc of body.uncertainties) {
      lines.push(`- **Uncertainty:** ${unc}`);
    }
  }
  lines.push('');
  lines.push('## Research Gaps');
  if (body.researchGaps.length === 0) {
    lines.push('- No significant unresolved research gaps identified within current scope.');
  } else {
    for (const gap of body.researchGaps) {
      lines.push(`- ${gap}`);
    }
  }
  lines.push('');
  lines.push('## Critical Assessment');
  lines.push(body.criticalAssessment);
  lines.push('');
  for (const lim of body.limitations) {
    lines.push(`- **Limitation:** ${lim}`);
  }
  lines.push('');
  lines.push('## Conclusions');
  lines.push(body.conclusion);
  lines.push('');
  lines.push('## Recommendations');
  if (body.recommendations.length === 0) {
    lines.push('- Review cited primary sources before operational decision-making.');
  } else {
    for (const rec of body.recommendations) {
      lines.push(`- ${rec}`);
    }
  }
  lines.push('');
  lines.push('## References');
  for (const ref of references) {
    const datePart = ref.publishedDate ? ` (${ref.publishedDate})` : '';
    lines.push(`${ref.index}. [${ref.title}](${ref.url}) — *${ref.domain}*${datePart}`);
  }
  lines.push('');
  return lines.join('\n');
}

export async function runReportAgent(params: {
  question: string;
  depth: ResearchDepth;
  mode: ResearchMode;
  cyclesExecuted: number;
  plan: ResearchPlan;
  evidence: CollectedEvidence;
  analysis: AnalysisOutput;
  verification: VerificationOutput;
  critic: CriticOutput;
  timeoutMs?: number;
  signal?: AbortSignal;
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
  generateJsonFn?: typeof generateStructuredJson;
}): Promise<ResearchReport> {
  const generateJson = params.generateJsonFn ?? generateStructuredJson;
  const validIndices = new Set(params.evidence.sources.map((s) => s.index));
  const sourceMap = new Map(params.evidence.sources.map((s) => [s.index, s]));
  const urlCheckMap = new Map((params.verification.urlChecks || []).map((u) => [u.sourceIndex, u]));

  const sharedContext = buildSharedResearchContextSummary({
    question: params.question,
    plan: params.plan,
    evidence: params.evidence,
    analysis: params.analysis,
    verification: params.verification,
    critic: params.critic,
  });

  const calculations = extractVerifiableCalculations(params.question);
  const calculationBlock =
    calculations.length > 0
      ? `DETERMINISTIC CALCULATIONS:\n${calculations.map((c) => `- ${c.expression} = ${c.result}`).join('\n')}`
      : '';

  const profile = params.plan.questionProfile;
  const isLeanSimpleReport =
    profile?.complexity === 'simple' && params.depth !== 'deep';
  const highImpactDomain = profile?.highImpactDomain ?? null;
  const highImpactCaveat =
    highImpactDomain === 'medical'
      ? 'Informational research summary only — not medical advice; consult a licensed clinician before making diagnosis or treatment decisions.'
      : highImpactDomain === 'legal'
        ? 'Informational research summary only — not legal advice; consult a qualified attorney for jurisdiction-specific legal guidance.'
        : highImpactDomain === 'financial'
          ? 'Informational research summary only — not personalized financial, tax, or investment advice; consult a licensed advisor and verify current disclosures.'
          : null;

  const styleGuidance = isLeanSimpleReport
    ? 'Lead executiveSummary with a direct, crystal-clear answer in 2-3 sentences and keep every section concise without filler.'
    : profile?.requiresFormalReasoning
      ? 'Lead executiveSummary with a clear direct answer, show explicit stepwise logic/formulas in Technical Analysis, and address every sub-question thoroughly.'
      : 'Lead executiveSummary with a clear direct answer and address every planned sub-question thoroughly across keyFindings, technicalAnalysis, and comparativeAnalysis.';

  const sourceCatalog = params.evidence.sources
    .map((s) => {
      const check = urlCheckMap.get(s.index);
      const isWaf = s.retrievalStatus === 'retrieved' && (check?.httpStatus === 403 || check?.httpStatus === 429);
      const urlNote = check
        ? check.accessible
          ? 'URL OK'
          : isWaf
            ? `Retrieved (probe HTTP ${check.httpStatus})`
            : 'URL Unreachable'
        : 'Unprobed';
      return `[#${s.index}] ${s.title} (${s.domain} | ${s.retrievalStatus || 'retrieved'} | ${urlNote}) — ${s.url}`;
    })
    .join('\n');

  const factsSummary = params.evidence.extractedFacts
    .slice(0, 22)
    .map((f) => `[#${f.sourceIndex}] (${f.category}${f.associatedSubQuestion ? ` | ${f.associatedSubQuestion.slice(0, 50)}` : ''}) ${f.fact}`)
    .join('\n');

  const claimVerdicts = params.verification.claimChecks
    .map((c) => {
      const supp = c.supportingSourceIndices.map((i) => `#${i}`).join(', ') || 'none';
      const conf =
        c.conflictingSourceIndices && c.conflictingSourceIndices.length
          ? ` | Conflicting: ${c.conflictingSourceIndices.map((i) => `#${i}`).join(', ')}`
          : '';
      return `[${c.verdict}] ${c.claim} (Sources: ${supp}${conf}) — ${c.rationale}`;
    })
    .join('\n');

  const contradictionsSummary =
    params.verification.contradictoryFindings.length > 0
      ? params.verification.contradictoryFindings
          .map((c) => {
            const posA = (c.positionASourceIndices || []).map((i) => `#${i}`).join(', ') || 'none';
            const posB = (c.positionBSourceIndices || []).map((i) => `#${i}`).join(', ') || 'none';
            return `- ${c.topic} [${c.resolutionStatus || 'unresolved'}]: Position A (${posA}) "${c.positionA}" vs Position B (${posB}) "${c.positionB}" — ${c.assessment}`;
          })
          .join('\n')
      : 'None';

  const systemInstruction = `You are Agent 06: Report Generator Agent in NexusAI.
Synthesize the outputs from the Planner, Research, Analysis, Verification, and Critic agents into a rigorous, executive-grade research report covering all 13 structured sections.
${styleGuidance}

CRITICAL RULES:
1. Only cite source indices that exist in the Retrieved Source Catalog below.
2. NEVER state claims marked "Partially Verified", "Needs Review", "Contradicted", "Unverifiable", or "Unverified" as established or settled facts. Explicitly qualify uncertainty, single-source, single-domain, snippet-only, or unreachable limitations in the text.
3. For every contradiction in the verification audit, present BOTH conflicting positions with their supporting source indices ([#A] vs [#B]).
4. Include the Critic Agent's quality assessment, unanswered questions, critical inconsistencies, limitations, and actionable recommendations honestly without overstating certainty.
5. Never invent citations, URLs, numbers, or claim external verification occurred unless listed in the verification audit.${
    highImpactCaveat
      ? `\n6. High-Impact Domain Rule: Include an explicit responsible caveat stating that this output is informational only and not professional ${highImpactDomain} advice.`
      : ''
  }`;

  const boundedPromptQuestion = buildQuestionDigest(params.question, 1100);
  const boundedCompactQuestion = buildQuestionDigest(params.question, 450);

  const prompt = `Research Question: "${boundedPromptQuestion}"
Objective: "${params.plan.objective}"
Cycles Executed: ${params.cyclesExecuted}

${sharedContext}
${calculationBlock ? `\n${calculationBlock}\n` : ''}
RETRIEVED SOURCE CATALOG:
${sourceCatalog}

EXTRACTED FACTS:
${factsSummary}

ANALYSIS INSIGHTS:
${params.analysis.importantInsights.join('\n')}
Technical Implications: ${(params.analysis.technicalImplications || []).join('; ') || 'None noted'}
Economic Implications: ${(params.analysis.economicImplications || []).join('; ') || 'None noted'}
Uncertainties: ${(params.analysis.uncertainties || []).join('; ') || 'None noted'}

CROSS-SOURCE COMPARISONS:
${params.analysis.crossSourceComparisons.map((c) => `${c.topic} [${c.sourceIndices.map((i) => `#${i}`).join(', ')}]: Consensus=${c.consensus} | Divergences=${c.divergences}`).join('\n')}

VERIFICATION AUDIT:
${params.verification.traceabilitySummary}
Claim Verdicts:
${claimVerdicts}
Contradictory Findings:
${contradictionsSummary}
Flagged claims: ${params.verification.flaggedUnreliableClaims.join('; ') || 'None'}

CRITIC EVALUATION:
Assessment: ${params.critic.completenessAssessment}
Quality Summary: ${params.critic.finalQualityAssessment || params.critic.evidenceQualitySummary}
Unanswered Sub-Questions: ${(params.critic.unansweredSubQuestions || []).join('; ') || 'None'}
Critical Inconsistencies: ${(params.critic.criticalInconsistencies || []).join('; ') || 'None'}
Gaps: ${params.critic.reasoningGaps.join('; ') || 'None'}
Missing Info: ${params.critic.missingInformation.join('; ') || 'None'}
Actionable Recommendations: ${params.critic.improvementSuggestions.join('; ') || 'None'}

Generate the complete structured research report.`;

  const compactSubQuestions = params.plan.subQuestions
    .slice(0, 5)
    .map((sq) => sq.slice(0, 110))
    .join(' | ');
  const compactSources = params.evidence.sources
    .slice(0, 8)
    .map((s) => `[#${s.index}] ${s.title.slice(0, 75)} (${s.domain}) — ${s.url.slice(0, 90)}`)
    .join('\n');
  const compactClaimVerdicts = claimVerdicts.slice(0, 850);
  const compactContradictions = contradictionsSummary.slice(0, 500);
  const compactCriticAssessment = (
    params.critic.finalQualityAssessment || params.critic.evidenceQualitySummary
  ).slice(0, 350);
  const compactSuggestions = params.critic.improvementSuggestions
    .slice(0, 3)
    .map((s) => s.slice(0, 110))
    .join('; ');

  const compactPrompt = `Research Question: "${boundedCompactQuestion}"
Objective: "${params.plan.objective.slice(0, 180)}" (${params.cyclesExecuted} cycles)
Sub-Questions: ${compactSubQuestions}

SOURCES:
${compactSources}

VERIFICATION VERDICTS:
${compactClaimVerdicts}

CONTRADICTIONS:
${compactContradictions}

CRITIC (${params.critic.completenessAssessment}):
${compactCriticAssessment}
Suggestions: ${compactSuggestions}

Generate the complete structured research report while qualifying unverified/partially-verified/contradicted claims accurately.`;

  const compactResponseSchema: Record<string, unknown> = {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      executiveSummary: { type: Type.STRING },
      methodology: { type: Type.STRING },
      keyFindings: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            heading: { type: Type.STRING },
            summary: { type: Type.STRING },
            supportingEvidence: { type: Type.STRING },
            citationIndices: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          },
          required: ['heading', 'summary', 'supportingEvidence', 'citationIndices'],
        },
      },
      supportingEvidenceOverview: { type: Type.STRING },
      analysisAndInsights: { type: Type.ARRAY, items: { type: Type.STRING } },
      verificationResultsSummary: { type: Type.STRING },
      limitations: { type: Type.ARRAY, items: { type: Type.STRING } },
      conclusion: { type: Type.STRING },
      recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: [
      'title',
      'executiveSummary',
      'methodology',
      'keyFindings',
      'supportingEvidenceOverview',
      'analysisAndInsights',
      'verificationResultsSummary',
      'limitations',
      'conclusion',
      'recommendations',
    ],
  };

  const fullResponseSchema: Record<string, unknown> = {
    type: Type.OBJECT,
    properties: {
      title: { type: Type.STRING },
      executiveSummary: { type: Type.STRING },
      methodology: { type: Type.STRING },
      keyFindings: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            heading: { type: Type.STRING },
            summary: { type: Type.STRING },
            supportingEvidence: { type: Type.STRING },
            citationIndices: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          },
          required: ['heading', 'summary', 'supportingEvidence', 'citationIndices'],
        },
      },
      technicalAnalysis: { type: Type.STRING },
      comparativeAnalysis: { type: Type.STRING },
      supportingEvidenceOverview: { type: Type.STRING },
      contradictoryFindings: { type: Type.ARRAY, items: { type: Type.STRING } },
      uncertainties: { type: Type.ARRAY, items: { type: Type.STRING } },
      analysisAndInsights: { type: Type.ARRAY, items: { type: Type.STRING } },
      verificationResultsSummary: { type: Type.STRING },
      limitations: { type: Type.ARRAY, items: { type: Type.STRING } },
      researchGaps: { type: Type.ARRAY, items: { type: Type.STRING } },
      criticalAssessment: { type: Type.STRING },
      conclusion: { type: Type.STRING },
      recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
    },
    required: [
      'title',
      'executiveSummary',
      'methodology',
      'keyFindings',
      'technicalAnalysis',
      'comparativeAnalysis',
      'supportingEvidenceOverview',
      'contradictoryFindings',
      'uncertainties',
      'analysisAndInsights',
      'verificationResultsSummary',
      'limitations',
      'researchGaps',
      'criticalAssessment',
      'conclusion',
      'recommendations',
    ],
  };

  const isDeepOrComplexReport =
    profile?.recommendedDepth === 'deep' ||
    profile?.complexity === 'complex' ||
    profile?.complexity === 'multi_part';

  const body = await generateJson<RawReportBody>({
    label: 'Report Generator Agent',
    stage: 'report',
    thinkingLevel: isDeepOrComplexReport ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
    timeoutMs: params.timeoutMs,
    signal: params.signal,
    onRetry: params.onRetry,
    systemInstruction,
    compactSystemInstruction:
      'Report Generator Agent: return valid structured JSON answering the question directly, qualifying all unverified/partially-verified/contradicted claims, and citing only valid source indices.',
    prompt,
    compactPrompt,
    responseSchema: isLeanSimpleReport ? compactResponseSchema : fullResponseSchema,
    compactResponseSchema,
  });

  if (
    !body ||
    typeof body.title !== 'string' ||
    body.title.trim().length === 0 ||
    typeof body.executiveSummary !== 'string' ||
    body.executiveSummary.trim().length === 0 ||
    !Array.isArray(body.keyFindings) ||
    body.keyFindings.length === 0
  ) {
    throw new Error('Report Generator Agent returned an incomplete report structure.');
  }

  const normalizedFindings = body.keyFindings
    .filter((f) => f && typeof f.heading === 'string' && f.heading.trim().length > 0)
    .map((f) => ({
      heading: f.heading.trim(),
      summary: typeof f.summary === 'string' ? f.summary.trim() : '',
      supportingEvidence: typeof f.supportingEvidence === 'string' ? f.supportingEvidence.trim() : '',
      citationIndices: Array.from(
        new Set(
          (Array.isArray(f.citationIndices) ? f.citationIndices : []).filter((idx) =>
            validIndices.has(idx)
          )
        )
      ),
    }));

  if (normalizedFindings.length === 0) {
    throw new Error('Report Generator Agent returned an incomplete report structure.');
  }

  const contradictoryFindings = cleanStringArray(body.contradictoryFindings);
  // Guarantee every contradiction audited by Verification appears with both sides' supporting sources
  for (const conflict of params.verification.contradictoryFindings) {
    const topicLower = conflict.topic.toLowerCase();
    const posAStrs = (conflict.positionASourceIndices || [])
      .map((i) => `#${i}`)
      .join(', ');
    const posBStrs = (conflict.positionBSourceIndices || [])
      .map((i) => `#${i}`)
      .join(', ');
    const alreadyCovered = contradictoryFindings.some((c) =>
      c.toLowerCase().includes(topicLower)
    );
    if (!alreadyCovered) {
      contradictoryFindings.push(
        `${conflict.topic} (${conflict.resolutionStatus || 'unresolved'}): Position A [${posAStrs || 'unattributed'}]: ${conflict.positionA} vs. Position B [${posBStrs || 'unattributed'}]: ${conflict.positionB} — ${conflict.assessment}`
      );
    }
  }

  const uncertainties = cleanStringArray(body.uncertainties);
  const nonFullyVerifiedClaims = params.verification.claimChecks.filter(
    (c) =>
      c.verdict === 'Contradicted' ||
      c.verdict === 'Unverifiable' ||
      c.verdict === 'Unverified' ||
      c.verdict === 'Needs Review' ||
      c.verdict === 'Partially Verified'
  );
  for (const claim of nonFullyVerifiedClaims) {
    const snippetKey = claim.claim.slice(0, 32).toLowerCase();
    const isAlreadyMentioned =
      uncertainties.some((u) => u.toLowerCase().includes(snippetKey)) ||
      contradictoryFindings.some((c) => c.toLowerCase().includes(snippetKey));
    if (!isAlreadyMentioned) {
      uncertainties.push(
        `[${claim.verdict}] ${claim.claim} — ${claim.rationale}`
      );
    }
  }

  const limitations = cleanStringArray(body.limitations);
  const snippetCount = params.evidence.sources.filter(
    (s) => s.retrievalStatus === 'snippet_only' || s.retrievalStatus === 'fallback_api'
  ).length;
  if (snippetCount > 0 && !limitations.some((l) => /snippet|fallback/i.test(l))) {
    limitations.push(
      `${snippetCount} of ${params.evidence.sources.length} sources relied on snippet-only or fallback API extracts rather than full primary-text retrieval.`
    );
  }
  const hardUnreachableCount = (params.verification.urlChecks || []).filter((u) => {
    if (u.accessible) return false;
    const src = sourceMap.get(u.sourceIndex);
    return !(src?.retrievalStatus === 'retrieved' && (u.httpStatus === 403 || u.httpStatus === 429));
  }).length;
  if (hardUnreachableCount > 0 && !limitations.some((l) => /unreachable|http|url/i.test(l))) {
    limitations.push(
      `${hardUnreachableCount} retrieved source URL(s) could not be confirmed reachable during live HTTP validation.`
    );
  }

  if (
    highImpactCaveat &&
    !limitations.some((l) => /not (medical|legal|personalized financial).*advice/i.test(l))
  ) {
    limitations.unshift(highImpactCaveat);
  }

  const researchGaps = cleanStringArray(body.researchGaps);
  if (researchGaps.length === 0) {
    researchGaps.push(
      ...cleanStringArray([
        ...(params.critic.unansweredSubQuestions || []),
        ...params.critic.reasoningGaps,
        ...params.critic.missingInformation,
      ])
    );
  }

  const recommendations = cleanStringArray(body.recommendations);
  if (recommendations.length === 0) {
    recommendations.push(...cleanStringArray(params.critic.improvementSuggestions));
  }

  const references: ReportReference[] = params.evidence.sources.map((s) => ({
    index: s.index,
    title: s.title,
    url: s.url,
    domain: s.domain,
    publishedDate: s.publishedDate,
  }));

  const defaultTechnicalAnalysis =
    (body.technicalAnalysis || '').trim() ||
    [
      calculations.length > 0
        ? `Deterministic Arithmetic Verification: ${calculations.map((c) => `${c.expression} = ${c.result}`).join('; ')}.`
        : '',
      ...(params.analysis.technicalImplications || []),
    ]
      .filter(Boolean)
      .join(' ') ||
    params.analysis.importantInsights[0] ||
    body.supportingEvidenceOverview;

  const defaultComparativeAnalysis =
    (body.comparativeAnalysis || '').trim() ||
    params.analysis.crossSourceComparisons
      .map((c) => `${c.topic}: ${c.consensus}${c.divergences ? ` (Divergences: ${c.divergences})` : ''}`)
      .join(' ') ||
    `Synthesized across ${params.evidence.sources.length} retrieved source(s).`;

  const verifiedClaims = params.verification.claimChecks.filter((c) => c.verdict === 'Verified');
  const uncertainClaims = params.verification.claimChecks.filter(
    (c) => c.verdict === 'Partially Verified' || c.verdict === 'Needs Review'
  );
  const unsupportedOrContradictedClaims = params.verification.claimChecks.filter(
    (c) =>
      c.verdict === 'Contradicted' ||
      c.verdict === 'Unverifiable' ||
      c.verdict === 'Unverified'
  );

  const unresolvedContradictionsCount = params.verification.contradictoryFindings.filter(
    (c) => (c.resolutionStatus ?? 'unresolved') === 'unresolved'
  ).length;
  const allSourcesSnippetOrFallback =
    params.evidence.sources.length > 0 && snippetCount === params.evidence.sources.length;
  const totalAudited = params.verification.claimChecks.length;

  let confidenceLevel: 'High' | 'Moderate' | 'Low' = 'High';
  let confidenceRationale =
    'All audited claims were corroborated across independent retrieved sources with no unresolved contradictions.';

  if (
    totalAudited === 0 ||
    unsupportedOrContradictedClaims.length > 0 ||
    unresolvedContradictionsCount > 0 ||
    verifiedClaims.length === 0
  ) {
    confidenceLevel = 'Low';
    confidenceRationale = `${verifiedClaims.length}/${totalAudited} claims Verified, ${uncertainClaims.length} uncertain/partial, ${unsupportedOrContradictedClaims.length} unsupported or contradicted, and ${unresolvedContradictionsCount} unresolved contradiction(s).`;
  } else if (
    uncertainClaims.length > 0 ||
    allSourcesSnippetOrFallback ||
    hardUnreachableCount > 0 ||
    params.critic.completenessAssessment === 'Needs Refinement'
  ) {
    confidenceLevel = 'Moderate';
    confidenceRationale = `${verifiedClaims.length}/${totalAudited} claims Verified; ${uncertainClaims.length} claim(s) Partially Verified or Needs Review${allSourcesSnippetOrFallback ? ' (snippet-only retrieval scope)' : ''}.`;
  }

  const auditBreakdownLine = `Epistemic Status Breakdown: ${verifiedClaims.length} Verified fact(s), ${uncertainClaims.length} Uncertain / Partially Verified or Needs Review claim(s), ${unsupportedOrContradictedClaims.length} Unsupported / Unverifiable or Contradicted claim(s). Overall Confidence: ${confidenceLevel} — ${confidenceRationale}`;
  const rawVerificationSummary =
    (body.verificationResultsSummary || '').trim() || params.verification.traceabilitySummary;
  const verificationResultsSummary = rawVerificationSummary.includes('Epistemic Status Breakdown:')
    ? rawVerificationSummary
    : `${rawVerificationSummary}\n\n${auditBreakdownLine}`;

  const generatedAt = new Date().toISOString();
  const normalizedBody: RawReportBody = {
    ...body,
    technicalAnalysis: defaultTechnicalAnalysis,
    comparativeAnalysis: defaultComparativeAnalysis,
    keyFindings: normalizedFindings,
    contradictoryFindings,
    uncertainties,
    analysisAndInsights: cleanStringArray(body.analysisAndInsights),
    limitations,
    researchGaps,
    recommendations,
    verificationResultsSummary,
    criticalAssessment:
      (body.criticalAssessment || '').trim() ||
      params.critic.finalQualityAssessment ||
      params.critic.evidenceQualitySummary,
  };

  const agentContributions = [
    `**Planner Agent:** Defined objective ("${params.plan.objective}"), ${params.plan.subQuestions.length} sub-question(s), ${params.plan.searchQueries.length} search query/queries, and ${params.plan.subtasks.length} subtask(s).`,
    `**Research Agent:** Executed ${params.evidence.queriesExecuted.length} search query/queries and collected ${params.evidence.sources.length} source(s) with ${params.evidence.extractedFacts.length} extracted fact(s).`,
    `**Analysis Agent:** Synthesized ${params.analysis.importantInsights.length} key insight(s) and ${params.analysis.crossSourceComparisons.length} cross-source comparison(s).`,
    `**Verification Agent:** Audited ${params.verification.claimChecks.length} claim(s) (${verifiedClaims.length} Verified, ${uncertainClaims.length} Partially Verified/Needs Review, ${unsupportedOrContradictedClaims.length} Contradicted/Unverifiable) and ${params.verification.contradictoryFindings.length} contradiction(s).`,
    `**Critic Agent:** Issued "${params.critic.completenessAssessment}" quality verdict across ${params.cyclesExecuted} cycle(s), surfacing ${params.critic.reasoningGaps.length} reasoning gap(s) and ${params.critic.improvementSuggestions.length} actionable suggestion(s).`,
    `**Report Generator Agent:** Compiled structured citation-linked report with ${references.length} verified reference(s) and overall confidence "${confidenceLevel}".`,
  ];

  const markdownReport = buildMarkdownReport(normalizedBody, references, {
    question: params.question,
    depth: params.depth,
    mode: params.mode,
    cycles: params.cyclesExecuted,
    generatedAt,
    confidenceLevel,
    confidenceRationale,
    agentContributions,
  });

  return {
    ...normalizedBody,
    references,
    markdownReport,
    confidenceLevel,
    confidenceRationale,
    generatedAt,
  };
}

