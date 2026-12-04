export type AgentId =
  | 'planner'
  | 'research'
  | 'analysis'
  | 'verification'
  | 'critic'
  | 'report';

export type LifecycleStatus =
  | 'PENDING'
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'COMPLETED_WITH_WARNINGS'
  | 'NEEDS_REVIEW'
  | 'RETRYING'
  | 'PAUSED'
  | 'FAILED'
  | 'SKIPPED'
  | 'CANCELLED';

export type AgentStatus = LifecycleStatus;
export type SessionStatus = LifecycleStatus;

export type PipelineStage =
  | 'planner'
  | 'research'
  | 'analysis'
  | 'verification'
  | 'critic'
  | 'report'
  | 'completed'
  | 'halted';

export type ResearchDepth = 'quick' | 'standard' | 'deep';
export type ResearchMode = 'balanced' | 'academic' | 'market';

export interface AgentMeta {
  id: AgentId;
  order: number;
  name: string;
  role: string;
  description: string;
}

export const AGENT_METADATA: AgentMeta[] = [
  {
    id: 'planner',
    order: 1,
    name: 'Planner Agent',
    role: 'Decomposition & Strategy',
    description:
      'Defines core research objectives, decomposes the question into sub-questions, establishes completion criteria, and formulates targeted search queries.',
  },
  {
    id: 'research',
    order: 2,
    name: 'Research Agent',
    role: 'Live Web Retrieval & Extraction',
    description:
      'Queries real web search providers, collects primary sources, deduplicates URLs, and maps extracted evidence to planned sub-questions.',
  },
  {
    id: 'analysis',
    order: 3,
    name: 'Analysis Agent',
    role: 'Cross-Source Synthesis',
    description:
      'Compares evidence across sources, surfaces trends, evaluates technical and economic implications, and separates evidence from interpretation.',
  },
  {
    id: 'verification',
    order: 4,
    name: 'Verification Agent',
    role: 'Claim Auditing & URL Validation',
    description:
      'Audits claims against retrieved sources, checks source URL accessibility, detects contradictions, and labels uncertain statements.',
  },
  {
    id: 'critic',
    order: 5,
    name: 'Critic Agent',
    role: 'Completeness & Quality Gate',
    description:
      'Evaluates research completeness against the plan, flags unanswered sub-questions and evidence gaps, and triggers bounded follow-up cycles.',
  },
  {
    id: 'report',
    order: 6,
    name: 'Report Generator Agent',
    role: 'Structured Synthesis & Export',
    description:
      'Synthesizes all preceding outputs, verification limits, gaps, and recommendations into a source-linked report with Markdown and PDF export.',
  },
];

export type QuestionCategory =
  | 'factual'
  | 'analytical'
  | 'technical'
  | 'programming'
  | 'mathematical'
  | 'comparative'
  | 'business'
  | 'academic'
  | 'multidisciplinary'
  | 'real_world';

export type QuestionComplexity = 'simple' | 'moderate' | 'complex' | 'multi_part';

export interface QuestionProfile {
  category: QuestionCategory;
  complexity: QuestionComplexity;
  dimensions: string[];
  requiresCurrentSources: boolean;
  requiresFormalReasoning: boolean;
  recommendedDepth: ResearchDepth;
  expectedEvidenceTypes: string[];
  highImpactDomain?: 'medical' | 'legal' | 'financial' | null;
}

export interface ResearchSubtask {
  id: string;
  title: string;
  assignedAgent: string;
  rationale: string;
  dependsOn?: string[];
  expectedEvidence?: string;
}

export interface ResearchPlan {
  objective: string;
  scopeAndConstraints: string;
  searchStrategy?: string;
  requiredEvidence?: string[];
  completionCriteria?: string[];
  subQuestions: string[];
  searchQueries: string[];
  targetSourceTypes: string[];
  subtasks: ResearchSubtask[];
  questionProfile?: QuestionProfile;
}

export interface SourceDocument {
  id: string;
  index: number;
  title: string;
  url: string;
  domain: string;
  publisher?: string;
  publishedDate: string | null;
  snippet: string;
  queryUsed: string;
  associatedSubQuestion?: string;
  relevance?: 'high' | 'medium' | 'low';
  retrievalStatus?: 'retrieved' | 'snippet_only' | 'fallback_api' | 'unreachable';
  provider: 'tavily' | 'google_search_grounding' | 'open_web_api';
}

export interface ExtractedFact {
  fact: string;
  category: 'statistic' | 'date' | 'finding' | 'definition' | 'policy';
  sourceIndex: number;
  sourceUrl: string;
  sourceTitle: string;
  associatedSubQuestion?: string;
  relevance?: 'high' | 'medium' | 'low';
}

export type ErrorCategory =
  | 'timeout'
  | 'auth'
  | 'rate_limit'
  | 'network'
  | 'upstream'
  | 'validation';

export interface RequestTimingMetric {
  query: string;
  provider: 'tavily' | 'google_search_grounding' | 'open_web_api' | 'none';
  durationMs: number;
  status: 'ok' | 'fallback' | 'failed';
  sourceCount: number;
  errorCategory?: ErrorCategory;
  errorDetail?: string;
}

export interface CollectedEvidence {
  queriesExecuted: string[];
  sources: SourceDocument[];
  extractedFacts: ExtractedFact[];
  retrievalNotes: string;
  requestMetrics?: RequestTimingMetric[];
  partialExtractionUsed?: boolean;
}

export interface CrossSourceComparison {
  topic: string;
  consensus: string;
  divergences: string;
  sourceIndices: number[];
}

export interface EvidenceVsInterpretationItem {
  claim: string;
  observedEvidence: string;
  analyticalInterpretation: string;
  sourceIndices: number[];
}

export interface AnalysisOutput {
  crossSourceComparisons: CrossSourceComparison[];
  keyTrendsAndPatterns: string[];
  importantInsights: string[];
  technicalImplications?: string[];
  economicImplications?: string[];
  uncertainties?: string[];
  evidenceVsInterpretation: EvidenceVsInterpretationItem[];
}

export type VerificationVerdict =
  | 'Verified'
  | 'Partially Verified'
  | 'Needs Review'
  | 'Contradicted'
  | 'Unverified'
  | 'Unverifiable'
  // Legacy aliases accepted during migration/rendering:
  | 'Supported'
  | 'Partially Supported'
  | 'Insufficient Evidence';

export interface UrlCheckResult {
  sourceIndex: number;
  url: string;
  validSyntax: boolean;
  accessible: boolean;
  httpStatus: number | null;
  checkedAt: string;
  note?: string;
}

export interface ClaimVerification {
  claim: string;
  verdict: VerificationVerdict;
  rationale: string;
  supportingSourceIndices: number[];
  supportingSourceUrls: string[];
  conflictingSourceIndices?: number[];
  conflictingSourceUrls?: string[];
  verificationProcess: string;
}

export interface ContradictoryFinding {
  topic: string;
  positionA: string;
  positionB: string;
  sourceIndices: number[];
  positionASourceIndices?: number[];
  positionBSourceIndices?: number[];
  positionASourceUrls?: string[];
  positionBSourceUrls?: string[];
  resolutionStatus?: 'unresolved' | 'scope_dependent' | 'superseded';
  assessment: string;
}

export interface VerificationOutput {
  claimChecks: ClaimVerification[];
  contradictoryFindings: ContradictoryFinding[];
  flaggedUnreliableClaims: string[];
  urlChecks?: UrlCheckResult[];
  traceabilitySummary: string;
}

export interface CriticOutput {
  completenessAssessment: 'Sufficient' | 'Needs Refinement';
  evidenceQualitySummary: string;
  sourceDiversityAssessment?: string;
  unansweredSubQuestions?: string[];
  criticalInconsistencies?: string[];
  reasoningGaps: string[];
  missingInformation: string[];
  needsAdditionalResearch: boolean;
  followUpQueries: string[];
  improvementSuggestions: string[];
  finalQualityAssessment?: string;
}

export interface ReportFinding {
  heading: string;
  summary: string;
  supportingEvidence: string;
  citationIndices: number[];
}

export interface ReportReference {
  index: number;
  title: string;
  url: string;
  domain: string;
  publishedDate: string | null;
}

export interface ResearchReport {
  title: string;
  executiveSummary: string;
  methodology: string;
  keyFindings: ReportFinding[];
  technicalAnalysis?: string;
  comparativeAnalysis?: string;
  supportingEvidenceOverview: string;
  contradictoryFindings: string[];
  uncertainties?: string[];
  analysisAndInsights: string[];
  verificationResultsSummary: string;
  limitations: string[];
  researchGaps?: string[];
  criticalAssessment?: string;
  conclusion: string;
  recommendations?: string[];
  references: ReportReference[];
  markdownReport: string;
  confidenceLevel?: 'High' | 'Moderate' | 'Low';
  confidenceRationale?: string;
  generatedAt: string;
}

export interface AgentExecutionState<T = unknown> {
  agentId: AgentId;
  executionId: string | null;
  status: AgentStatus;
  progress: number;
  currentTask: string;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  cycle: number;
  retryCount: number;
  lastCheckpoint: string | null;
  output: T | null;
  error: string | null;
  errorCategory?: ErrorCategory | null;
}

export interface ResearchSession {
  id: string;
  researchRunId: string;
  question: string;
  depth: ResearchDepth;
  mode: ResearchMode;
  status: SessionStatus;
  currentStage: PipelineStage;
  currentAgent: AgentId | null;
  currentCycle: number;
  maxCycles: number;
  retryCount: number;
  lastCheckpoint: string | null;
  searchProviderUsed: 'tavily' | 'google_search_grounding' | 'open_web_api' | 'mixed' | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  errorMessage: string | null;
  errorCategory?: ErrorCategory | null;
  leaseOwner?: string | null;
  leaseExpiresAt?: string | null;
  heartbeatAt?: string | null;
  agents: {
    planner: AgentExecutionState<ResearchPlan>;
    research: AgentExecutionState<CollectedEvidence>;
    analysis: AgentExecutionState<AnalysisOutput>;
    verification: AgentExecutionState<VerificationOutput>;
    critic: AgentExecutionState<CriticOutput>;
    report: AgentExecutionState<ResearchReport>;
  };
  plan: ResearchPlan | null;
  evidence: CollectedEvidence | null;
  analysis: AnalysisOutput | null;
  verification: VerificationOutput | null;
  critic: CriticOutput | null;
  report: ResearchReport | null;
}

export interface SystemHealthStatus {
  geminiConfigured: boolean;
  tavilyConfigured: boolean;
  activeSearchProvider: 'tavily' | 'google_search_grounding';
  geminiPrimaryModel?: string;
  geminiFallbackModel?: string | null;
  environmentWarnings?: string[];
  persistenceBackend: 'postgres' | 'sqlite';
  durableExternalDatabaseConfigured: boolean;
  databaseConnected?: boolean;
  databaseLatencyMs?: number;
  databaseStatusMessage?: string;
  maxCycles: number;
  agentTimeoutMs: number;
  autoRetryAttempts?: number;
}

export type ResearchStreamEvent =
  | { type: 'session_snapshot'; session: ResearchSession }
  | {
      type: 'agent_update';
      sessionId: string;
      agentId: AgentId;
      state: AgentExecutionState;
      currentCycle: number;
      currentStage: PipelineStage;
      lastCheckpoint: string | null;
    }
  | { type: 'cycle_started'; sessionId: string; cycle: number; reason: string }
  | { type: 'session_completed'; session: ResearchSession }
  | { type: 'session_failed'; sessionId: string; error: string; session: ResearchSession };

export interface WorkspacePreferences {
  defaultDepth: ResearchDepth;
  defaultMode: ResearchMode;
  voiceLanguage: string;
  autoOpenCompletedReport: boolean;
  sidebarCollapsed: boolean;
}

export const DEFAULT_WORKSPACE_PREFERENCES: WorkspacePreferences = {
  defaultDepth: 'standard',
  defaultMode: 'balanced',
  voiceLanguage: 'en-US',
  autoOpenCompletedReport: false,
  sidebarCollapsed: false,
};
