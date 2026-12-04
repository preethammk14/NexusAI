import { ThinkingLevel, Type } from '@google/genai';
import { generateStructuredJson } from '../services/geminiClient.ts';
import {
  buildQuestionDigest,
  classifyResearchQuestion,
  deduplicateSearchQueries,
  extractVerifiableCalculations,
  tokenizeNormalized,
} from '../orchestration/researchContext.ts';
import type {
  QuestionProfile,
  ResearchDepth,
  ResearchMode,
  ResearchPlan,
} from '../../src/types/research.ts';

const DEPTH_GUIDANCE: Record<ResearchDepth, { queryCount: number; subtaskCount: number; scope: string }> = {
  quick: {
    queryCount: 2,
    subtaskCount: 3,
    scope: 'Focused rapid synthesis covering core facts and independent primary sources.',
  },
  standard: {
    queryCount: 3,
    subtaskCount: 4,
    scope: 'Comprehensive multi-angle investigation balancing breadth, empirical evidence, and cross-source validation.',
  },
  deep: {
    queryCount: 4,
    subtaskCount: 5,
    scope: 'Exhaustive deep-dive covering primary data, longitudinal trends, counter-arguments, and edge cases.',
  },
};

const MODE_GUIDANCE: Record<ResearchMode, string> = {
  balanced: 'Balance empirical evidence, industry reporting, and policy or practical implications.',
  academic: 'Prioritize peer-reviewed studies, technical benchmarks, primary datasets, and methodological rigor.',
  market: 'Prioritize adoption metrics, competitive landscape, regulatory frameworks, financial figures, and timeline milestones.',
};

export async function runPlannerAgent(params: {
  question: string;
  depth: ResearchDepth;
  mode: ResearchMode;
  signal?: AbortSignal;
  onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
  generateJsonFn?: typeof generateStructuredJson;
}): Promise<ResearchPlan> {
  const generateJson = params.generateJsonFn ?? generateStructuredJson;
  const questionProfile: QuestionProfile = classifyResearchQuestion(
    params.question,
    params.depth,
    params.mode
  );
  const calculations = extractVerifiableCalculations(params.question);
  const depthCfg = DEPTH_GUIDANCE[params.depth];
  const modeNote = MODE_GUIDANCE[params.mode];

  const effectiveQueryCount =
    params.depth === 'deep' && questionProfile.complexity === 'multi_part'
      ? 5
      : depthCfg.queryCount;
  const effectiveSubtaskCount =
    questionProfile.complexity === 'simple' && params.depth === 'quick'
      ? 3
      : Math.max(depthCfg.subtaskCount, Math.min(6, questionProfile.dimensions.length + 1));

  const dimensionsBlock =
    questionProfile.dimensions.length > 1
      ? `IDENTIFIED QUESTION DIMENSIONS (every dimension must be represented cleanly in subQuestions):\n${questionProfile.dimensions
          .map((d, i) => `${i + 1}. ${d.slice(0, 220)}`)
          .join('\n')}`
      : `Core Question Focus: ${(questionProfile.dimensions[0] || params.question).slice(0, 320)}`;

  const boundedFullQuestion = buildQuestionDigest(params.question, 1800);
  const boundedCompactQuestion = buildQuestionDigest(params.question, 650);

  const calcNote =
    calculations.length > 0
      ? `Detected quantitative expressions to evaluate deterministically: ${calculations
          .map((c) => `${c.expression} = ${c.result}`)
          .join('; ')}.`
      : '';

  const isLeanSimpleQuery =
    questionProfile.complexity === 'simple' && params.depth !== 'deep';

  const highImpactNote = questionProfile.highImpactDomain
    ? ` High-impact ${questionProfile.highImpactDomain} topic: require primary institutional/authoritative guidelines and scope limitations.`
    : '';

  const compactResponseSchema = {
    type: Type.OBJECT,
    properties: {
      objective: { type: Type.STRING },
      scopeAndConstraints: { type: Type.STRING },
      subQuestions: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      searchQueries: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      subtasks: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            title: { type: Type.STRING },
            assignedAgent: { type: Type.STRING },
            rationale: { type: Type.STRING },
          },
          required: ['id', 'title', 'assignedAgent', 'rationale'],
        },
      },
    },
    required: ['objective', 'scopeAndConstraints', 'subQuestions', 'searchQueries', 'subtasks'],
  };

  const fullResponseSchema = {
    type: Type.OBJECT,
    properties: {
      objective: { type: Type.STRING },
      scopeAndConstraints: { type: Type.STRING },
      searchStrategy: { type: Type.STRING },
      requiredEvidence: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      completionCriteria: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      subQuestions: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      searchQueries: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      targetSourceTypes: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      subtasks: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            title: { type: Type.STRING },
            assignedAgent: { type: Type.STRING },
            rationale: { type: Type.STRING },
            expectedEvidence: { type: Type.STRING },
          },
          required: ['id', 'title', 'assignedAgent', 'rationale'],
        },
      },
    },
    required: [
      'objective',
      'scopeAndConstraints',
      'searchStrategy',
      'requiredEvidence',
      'completionCriteria',
      'subQuestions',
      'searchQueries',
      'targetSourceTypes',
      'subtasks',
    ],
  };

  const plan = await generateJson<ResearchPlan>({
    label: 'Planner Agent',
    stage: 'planner',
    thinkingLevel: ThinkingLevel.LOW,
    signal: params.signal,
    onRetry: params.onRetry,
    systemInstruction: isLeanSimpleQuery
      ? `You are Agent 01: Planner Agent in NexusAI.
Profile: factual/simple, ${params.depth} depth (${depthCfg.scope}).
RULES: Generate ${effectiveQueryCount} crisp non-overlapping web search queries (4-10 keywords each, <= 120 chars), 1-2 focused sub-questions, and ${effectiveSubtaskCount} brief agent subtasks. Never fabricate facts.`
      : `You are Agent 01: Planner Agent in NexusAI.
Decompose the question into non-overlapping sub-questions, specify evidence criteria, design a multi-domain search strategy (>=2 independent sources per core claim), and assign concise subtasks across Research, Analysis, Verification, Critic, and Report agents.
Profile: category=${questionProfile.category}, complexity=${questionProfile.complexity}, depth=${params.depth} (${depthCfg.scope}), mode=${params.mode} (${modeNote}).
Expected Evidence: ${questionProfile.expectedEvidenceTypes.join(', ')}.${highImpactNote} ${calcNote}
RULES:
1. Produce ${effectiveQueryCount} distinct non-overlapping search queries (concise keyword phrasing <= 120 chars each so live search APIs return strong matches).
2. Cover EVERY distinct dimension in subQuestions cleanly.
3. Keep all summaries brief (1 sentence max). Never invent facts.`,
    compactSystemInstruction:
      'You are Planner Agent. Output valid JSON matching the schema with crisp searchQueries (<=120 chars each), subQuestions, and subtasks.',
    prompt: isLeanSimpleQuery
      ? `Plan a fast, direct factual lookup for:
"${boundedFullQuestion}"
Return objective, scopeAndConstraints, subQuestions, ${effectiveQueryCount} searchQueries, and ${effectiveSubtaskCount} subtasks.`
      : `Plan coordinated multi-agent research for:
"""
${boundedFullQuestion}
"""
${dimensionsBlock}

Produce ${effectiveQueryCount} non-overlapping concise searchQueries and ${effectiveSubtaskCount} concise subtasks.`,
    compactPrompt: `Plan research (${questionProfile.category}, ${params.depth}): "${boundedCompactQuestion}"
Return objective, scopeAndConstraints, up to ${Math.max(2, questionProfile.dimensions.length)} subQuestions, ${effectiveQueryCount} distinct searchQueries, and ${effectiveSubtaskCount} concise subtasks.`,
    responseSchema: isLeanSimpleQuery ? compactResponseSchema : fullResponseSchema,
    compactResponseSchema,
  });

  const normalizedQueries = deduplicateSearchQueries(
    plan.searchQueries || [],
    [],
    effectiveQueryCount
  );

  if (!plan.objective?.trim() || normalizedQueries.length === 0) {
    throw new Error('Planner Agent failed to produce a valid research plan with search queries.');
  }

  const normalizedSubQuestions = (plan.subQuestions || [])
    .map((q) => (typeof q === 'string' ? q.trim() : ''))
    .filter((q) => q.length > 0);

  // Guarantee multi-part dimensions are never dropped by Planner
  if (questionProfile.dimensions.length > 1) {
    for (const dim of questionProfile.dimensions) {
      const dimTokens = tokenizeNormalized(dim);
      const alreadyCovered = normalizedSubQuestions.some((sq) => {
        const sqTokens = new Set(tokenizeNormalized(sq));
        if (dimTokens.length === 0) return sq.toLowerCase() === dim.toLowerCase();
        let hits = 0;
        for (const t of dimTokens) {
          if (sqTokens.has(t)) hits += 1;
        }
        return hits / dimTokens.length >= 0.45;
      });
      if (!alreadyCovered) {
        normalizedSubQuestions.push(dim);
      }
    }
  }

  const normalizedSubtasks = Array.isArray(plan.subtasks)
    ? plan.subtasks
        .filter((s) => s && typeof s.title === 'string' && s.title.trim().length > 0)
        .map((s, idx) => ({
          id: s.id?.trim() || `st-${idx + 1}`,
          title: s.title.trim(),
          assignedAgent: s.assignedAgent?.trim() || 'Research Agent',
          rationale: s.rationale?.trim() || 'Required execution stage.',
          ...(s.expectedEvidence ? { expectedEvidence: s.expectedEvidence.trim() } : {}),
        }))
    : [];

  if (normalizedSubQuestions.length === 0 || normalizedSubtasks.length === 0) {
    throw new Error('Planner Agent returned incomplete sub-questions or subtask assignments.');
  }

  return {
    objective: plan.objective.trim(),
    scopeAndConstraints:
      plan.scopeAndConstraints?.trim() ||
      `${depthCfg.scope} (${params.mode} mode)`,
    searchStrategy:
      plan.searchStrategy?.trim() ||
      `Execute ${normalizedQueries.length} deduplicated queries across independent authoritative domains.`,
    requiredEvidence:
      Array.isArray(plan.requiredEvidence) && plan.requiredEvidence.length > 0
        ? plan.requiredEvidence
        : questionProfile.expectedEvidenceTypes,
    completionCriteria:
      Array.isArray(plan.completionCriteria) && plan.completionCriteria.length > 0
        ? plan.completionCriteria
        : [
            'All planned sub-questions addressed with direct source citations.',
            'Key claims verified against >=2 independent authoritative domains.',
          ],
    subQuestions: normalizedSubQuestions.slice(0, 8),
    searchQueries: normalizedQueries,
    targetSourceTypes:
      Array.isArray(plan.targetSourceTypes) && plan.targetSourceTypes.length > 0
        ? plan.targetSourceTypes
        : questionProfile.expectedEvidenceTypes,
    subtasks: normalizedSubtasks,
    questionProfile,
  };
}
