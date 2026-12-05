import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  Printer,
  RefreshCw,
} from 'lucide-react';
import { getMarkdownExportUrl } from '../services/researchApi';
import { SessionStatusIndicator, VerdictIndicator } from './StatusBadge';
import type { ResearchSession } from '../types/research';

interface ResearchResultsProps {
  session: ResearchSession;
  isRefining: boolean;
  onBackToWorkspace: () => void;
  onOpenPipeline: () => void;
  onApproveFollowUp: (queries?: string[]) => Promise<void>;
}

function scrollToElement(id: string) {
  const el = document.getElementById(id);
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

function isSafeExternalHref(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function ResearchResults({
  session,
  isRefining,
  onBackToWorkspace,
  onOpenPipeline,
  onApproveFollowUp,
}: ResearchResultsProps) {
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);

  const report = session.report;
  const verification = session.verification;
  const analysis = session.analysis;
  const evidence = session.evidence;
  const critic = session.critic;

  if (!report) {
    return (
      <main className="mx-auto max-w-5xl px-6 py-16 text-center space-y-4">
        <h1 className="font-display text-2xl font-semibold text-slate-100">
          Report Not Ready Yet
        </h1>
        <p className="text-sm text-slate-400">
          This research session has not completed report generation.
        </p>
        <button
          type="button"
          onClick={onOpenPipeline}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500"
        >
          View Live Pipeline
        </button>
      </main>
    );
  }

  const hasWarnings = session.status === 'COMPLETED_WITH_WARNINGS';

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(report.markdownReport);
      setCopiedMarkdown(true);
      setTimeout(() => setCopiedMarkdown(false), 2200);
    } catch {
      // Clipboard blocked in non-HTTPS contexts
    }
  };

  const sectionLinks = [
    { id: 'sec-summary', label: 'Executive Summary' },
    { id: 'sec-methodology', label: 'Methodology' },
    { id: 'sec-contributions', label: 'Agent Contributions' },
    { id: 'sec-findings', label: 'Key Findings' },
    ...(report.technicalAnalysis ? [{ id: 'sec-technical', label: 'Technical Analysis' }] : []),
    { id: 'sec-comparative', label: 'Comparative Analysis' },
    { id: 'sec-verification', label: 'Verified Claims' },
    { id: 'sec-contradictions', label: 'Contradictions' },
    { id: 'sec-critic', label: 'Critic Assessment' },
    { id: 'sec-recommendations', label: 'Recommendations' },
    { id: 'sec-references', label: `References (${report.references.length})` },
  ];

  const researchGaps =
    report.researchGaps && report.researchGaps.length > 0
      ? report.researchGaps
      : [...(critic?.reasoningGaps ?? []), ...(critic?.missingInformation ?? [])];

  const recommendations =
    report.recommendations && report.recommendations.length > 0
      ? report.recommendations
      : critic?.improvementSuggestions ?? [];

  return (
    <main className="mx-auto max-w-7xl px-4 sm:px-6 py-8 sm:py-10 space-y-7">
      {/* Top Action Bar */}
      <div className="no-print flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-800/80 pb-5">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onBackToWorkspace}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0B1120]/80 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Workspace</span>
          </button>
          <button
            type="button"
            onClick={onOpenPipeline}
            className="min-h-[38px] rounded-lg border border-slate-800 bg-transparent px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-900 whitespace-nowrap shrink-0"
          >
            Agent Pipeline
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {session.currentCycle < 4 && critic && critic.followUpQueries.length > 0 && (
            <button
              type="button"
              disabled={isRefining}
              onClick={() => onApproveFollowUp(critic.followUpQueries)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3.5 py-2 text-xs font-medium text-amber-200 hover:bg-amber-950/50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isRefining ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Run Follow-Up Pass</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleCopyMarkdown}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0B1120]/80 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            {copiedMarkdown ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                <span className="text-emerald-300">Copied MD</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copy Markdown</span>
              </>
            )}
          </button>

          <a
            href={getMarkdownExportUrl(session.id)}
            download
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0B1120]/80 px-4 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Download .md</span>
          </a>

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-gradient-to-r from-violet-600 via-blue-600 to-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:brightness-110 whitespace-nowrap shrink-0"
          >
            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Export PDF</span>
          </button>
        </div>
      </div>

      {hasWarnings && (
        <div
          role="status"
          className="no-print rounded-xl border border-amber-500/40 bg-amber-950/25 p-4 flex items-start gap-3 text-xs text-amber-200"
        >
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
          <p className="leading-relaxed">
            This report completed with verification notices (one or more claims were labeled{' '}
            <span className="font-semibold">Needs Review</span>,{' '}
            <span className="font-semibold">Partially Verified</span>, or{' '}
            <span className="font-semibold">Contradicted</span>, or retrieved sources relied on
            snippet-only fallback). Inspect the Verified Claims and Contradictions sections below.
          </p>
        </div>
      )}

      {/* Mobile Compact Section Jump Strip */}
      <nav
        aria-label="Report sections"
        className="no-print flex lg:hidden items-center gap-2 overflow-x-auto pb-1"
      >
        {sectionLinks.map((sec) => (
          <button
            key={sec.id}
            type="button"
            onClick={() => scrollToElement(sec.id)}
            className="rounded-lg border border-slate-800 bg-[#0B1120] px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-cyan-300 hover:border-slate-700 whitespace-nowrap shrink-0"
          >
            {sec.label}
          </button>
        ))}
      </nav>

      {/* Main Split: Sticky Table of Contents + Publication Document */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <aside className="no-print hidden lg:block lg:col-span-3 sticky top-24 nexus-panel rounded-xl p-4 space-y-3">
          <p className="text-xs font-semibold text-slate-200 px-2">Report Contents</p>
          <nav aria-label="Report table of contents" className="space-y-0.5">
            {sectionLinks.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => scrollToElement(sec.id)}
                className="block w-full text-left rounded-lg px-2.5 py-1.5 text-xs text-slate-400 hover:bg-slate-800/70 hover:text-cyan-300 transition-colors"
              >
                {sec.label}
              </button>
            ))}
          </nav>
        </aside>

        {/* Report Document Body */}
        <article className="lg:col-span-9 print-surface nexus-panel rounded-xl p-5 sm:p-10 space-y-10">
          {/* Document Header */}
          <header className="space-y-4 border-b border-slate-800/80 pb-8">
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400 print-text-muted">
              <SessionStatusIndicator status={session.status} />
              {report.confidenceLevel && (
                <>
                  <span aria-hidden="true">·</span>
                  <span
                    className={`font-medium ${
                      report.confidenceLevel === 'High'
                        ? 'text-emerald-300 print-text-dark'
                        : report.confidenceLevel === 'Moderate'
                          ? 'text-amber-300 print-text-dark'
                          : 'text-rose-300 print-text-dark'
                    }`}
                  >
                    Confidence: {report.confidenceLevel}
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="capitalize">{session.depth} depth</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">{session.mode} mode</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{session.currentCycle} cycle(s)</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{report.references.length} sources</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {new Date(report.generatedAt).toLocaleString()}
              </span>
            </div>

            <h1
              className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-slate-50 print-text-dark leading-tight"
              style={{ textWrap: 'balance' }}
            >
              {report.title}
            </h1>

            <p className="text-sm text-slate-300 print-text-muted leading-relaxed">
              <span className="font-semibold text-slate-200 print-text-dark">
                Research Question:{' '}
              </span>
              {session.question}
            </p>
          </header>

          {/* 1. Executive Summary */}
          <section id="sec-summary" className="space-y-3 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Executive Summary
            </h2>
            <p className="text-sm sm:text-base leading-relaxed text-slate-300 print-text-dark whitespace-pre-line max-w-[75ch]">
              {report.executiveSummary}
            </p>
          </section>

          {/* 2. Research Methodology */}
          <section id="sec-methodology" className="space-y-3 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Research Methodology
            </h2>
            <p className="text-sm leading-relaxed text-slate-300 print-text-muted max-w-[75ch]">
              {report.methodology}
            </p>
          </section>

          {/* 3. Individual Agent Contributions */}
          <section id="sec-contributions" className="space-y-4 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Individual Agent Contributions
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              {[
                {
                  name: '01. Planner Agent',
                  durationMs: session.agents.planner.durationMs,
                  detail: session.plan
                    ? `${session.plan.subQuestions.length} sub-questions · ${session.plan.searchQueries.length} queries · ${session.plan.objective}`
                    : session.agents.planner.currentTask,
                },
                {
                  name: '02. Research Agent',
                  durationMs: session.agents.research.durationMs,
                  detail: evidence
                    ? `${evidence.sources.length} sources · ${evidence.extractedFacts.length} facts · ${evidence.queriesExecuted.length} queries executed`
                    : session.agents.research.currentTask,
                },
                {
                  name: '03. Analysis Agent',
                  durationMs: session.agents.analysis.durationMs,
                  detail: analysis
                    ? `${analysis.importantInsights.length} insights · ${analysis.crossSourceComparisons.length} cross-source comparisons`
                    : session.agents.analysis.currentTask,
                },
                {
                  name: '04. Verification Agent',
                  durationMs: session.agents.verification.durationMs,
                  detail: verification
                    ? `${verification.claimChecks.length} claims audited · ${verification.contradictoryFindings.length} contradictions evaluated`
                    : session.agents.verification.currentTask,
                },
                {
                  name: '05. Critic Agent',
                  durationMs: session.agents.critic.durationMs,
                  detail: critic
                    ? `${critic.completenessAssessment} verdict · ${critic.reasoningGaps.length} gaps · ${critic.improvementSuggestions.length} recommendations`
                    : session.agents.critic.currentTask,
                },
                {
                  name: '06. Report Generator Agent',
                  durationMs: session.agents.report.durationMs,
                  detail: `${report.references.length} verified references · Confidence: ${report.confidenceLevel ?? 'Moderate'}`,
                },
              ].map((item) => (
                <div
                  key={item.name}
                  className="rounded-lg border border-slate-800/80 bg-[#060913]/65 p-3.5 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-200 print-text-dark">{item.name}</span>
                    {item.durationMs !== null && (
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {(item.durationMs / 1000).toFixed(1)}s
                      </span>
                    )}
                  </div>
                  <p className="text-slate-400 print-text-muted leading-relaxed">{item.detail}</p>
                </div>
              ))}
            </div>
          </section>

          {/* 3. Key Research Findings */}
          <section id="sec-findings" className="space-y-5 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Key Research Findings
            </h2>
            <div className="divide-y divide-slate-800/80 border-t border-slate-800/80">
              {report.keyFindings.map((finding, idx) => (
                <div key={idx} className="py-5 space-y-2.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="font-display text-base font-semibold text-slate-100 print-text-dark">
                      {idx + 1}. {finding.heading}
                    </h3>
                    {finding.citationIndices.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 no-print">
                        {finding.citationIndices.map((cit) => (
                          <button
                            key={cit}
                            type="button"
                            onClick={() => scrollToElement(`ref-${cit}`)}
                            className="font-mono text-xs text-cyan-300 hover:text-cyan-200 underline tabular-nums"
                          >
                            [#{cit}]
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <p className="text-sm leading-relaxed text-slate-300 print-text-dark max-w-[75ch]">
                    {finding.summary}
                  </p>
                  <p className="text-xs leading-relaxed text-slate-400 print-text-muted">
                    <span className="font-semibold text-slate-300 print-text-dark">
                      Supporting Evidence:{' '}
                    </span>
                    {finding.supportingEvidence}
                  </p>
                </div>
              ))}
            </div>
          </section>

          {/* 4. Technical Analysis */}
          {report.technicalAnalysis && (
            <section id="sec-technical" className="space-y-3 scroll-mt-24">
              <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
                Technical Analysis
              </h2>
              <p className="text-sm leading-relaxed text-slate-300 print-text-dark whitespace-pre-line max-w-[75ch]">
                {report.technicalAnalysis}
              </p>
            </section>
          )}

          {/* 5. Comparative Analysis */}
          <section id="sec-comparative" className="space-y-4 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Comparative Analysis
            </h2>
            {report.comparativeAnalysis && (
              <p className="text-sm leading-relaxed text-slate-300 print-text-muted max-w-[75ch]">
                {report.comparativeAnalysis}
              </p>
            )}
            {analysis && analysis.crossSourceComparisons.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2.5 pr-4 font-medium">Topic</th>
                      <th className="py-2.5 pr-4 font-medium">Consensus</th>
                      <th className="py-2.5 pr-4 font-medium">Divergences</th>
                      <th className="py-2.5 font-medium">Sources</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {analysis.crossSourceComparisons.map((comp, idx) => (
                      <tr key={idx} className="align-top">
                        <td className="py-3 pr-4 font-medium text-slate-200 print-text-dark max-w-[200px]">
                          {comp.topic}
                        </td>
                        <td className="py-3 pr-4 text-slate-300 print-text-muted">
                          {comp.consensus}
                        </td>
                        <td className="py-3 pr-4 text-slate-400 print-text-muted">
                          {comp.divergences}
                        </td>
                        <td className="py-3 font-mono tabular-nums whitespace-nowrap">
                          {comp.sourceIndices.length > 0
                            ? comp.sourceIndices.map((sIdx) => (
                                <button
                                  key={sIdx}
                                  type="button"
                                  onClick={() => scrollToElement(`ref-${sIdx}`)}
                                  className="mr-1.5 text-cyan-300 hover:underline"
                                >
                                  [#{sIdx}]
                                </button>
                              ))
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 6. Verified Claims & Evidence */}
          <section id="sec-verification" className="space-y-5 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Verified Claims &amp; Evidence Audit
            </h2>
            <p className="text-sm leading-relaxed text-slate-300 print-text-muted max-w-[75ch]">
              {report.supportingEvidenceOverview}
            </p>
            <p className="text-sm leading-relaxed text-slate-300 print-text-muted max-w-[75ch]">
              {report.verificationResultsSummary}
            </p>
            {report.confidenceLevel && report.confidenceRationale && (
              <p className="text-xs leading-relaxed text-slate-400 print-text-muted max-w-[75ch]">
                <span className="font-semibold text-slate-200 print-text-dark">
                  Confidence Indicator ({report.confidenceLevel}):{' '}
                </span>
                {report.confidenceRationale}
              </p>
            )}

            {verification && verification.claimChecks.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2.5 pr-4 font-medium">Audited Claim</th>
                      <th className="py-2.5 pr-4 font-medium">Verdict</th>
                      <th className="py-2.5 pr-4 font-medium">Verification Basis</th>
                      <th className="py-2.5 font-medium">Sources</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {verification.claimChecks.map((check, idx) => (
                      <tr key={idx} className="align-top">
                        <td className="py-3 pr-4 text-slate-200 print-text-dark max-w-sm">
                          <p className="font-medium">{check.claim}</p>
                          <p className="mt-1 text-slate-400">{check.rationale}</p>
                        </td>
                        <td className="py-3 pr-4">
                          <VerdictIndicator verdict={check.verdict} />
                        </td>
                        <td className="py-3 pr-4 text-slate-400 print-text-muted">
                          {check.verificationProcess}
                        </td>
                        <td className="py-3 font-mono tabular-nums space-y-1">
                          <div>
                            {check.supportingSourceIndices.length > 0
                              ? check.supportingSourceIndices.map((sIdx) => (
                                  <button
                                    key={sIdx}
                                    type="button"
                                    onClick={() => scrollToElement(`ref-${sIdx}`)}
                                    className="mr-1.5 text-cyan-300 hover:underline"
                                  >
                                    [#{sIdx}]
                                  </button>
                                ))
                              : '—'}
                          </div>
                          {check.conflictingSourceIndices && check.conflictingSourceIndices.length > 0 && (
                            <div className="text-[11px] text-amber-300">
                              <span className="font-sans text-slate-400 mr-1">Conflicts:</span>
                              {check.conflictingSourceIndices.map((cIdx) => (
                                <button
                                  key={cIdx}
                                  type="button"
                                  onClick={() => scrollToElement(`ref-${cIdx}`)}
                                  className="mr-1.5 text-amber-300 hover:underline"
                                >
                                  [#{cIdx}]
                                </button>
                              ))}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {analysis && analysis.evidenceVsInterpretation.length > 0 && (
              <div className="pt-2 overflow-x-auto">
                <h3 className="text-sm font-semibold text-slate-200 print-text-dark mb-3">
                  Evidence vs. Interpretation Breakdown
                </h3>
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2.5 pr-4 font-medium">Claim / Theme</th>
                      <th className="py-2.5 pr-4 font-medium">Observed Evidence</th>
                      <th className="py-2.5 font-medium">Analytical Interpretation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {analysis.evidenceVsInterpretation.map((item, idx) => (
                      <tr key={idx} className="align-top">
                        <td className="py-3 pr-4 font-medium text-slate-200 print-text-dark">
                          {item.claim}
                        </td>
                        <td className="py-3 pr-4 text-slate-300 print-text-muted">
                          {item.observedEvidence}
                        </td>
                        <td className="py-3 text-slate-400 print-text-muted">
                          {item.analyticalInterpretation}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 7. Contradictions & Verification Warnings */}
          <section id="sec-contradictions" className="space-y-4 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Contradictions &amp; Verification Warnings
            </h2>
            {verification && verification.contradictoryFindings.length > 0 ? (
              <div className="divide-y divide-slate-800/70 border-t border-slate-800/70">
                {verification.contradictoryFindings.map((item, idx) => {
                  const posASrcs = item.positionASourceIndices ?? [];
                  const posBSrcs = item.positionBSourceIndices ?? [];
                  const fallbackSrcs =
                    posASrcs.length === 0 && posBSrcs.length === 0 ? item.sourceIndices : [];
                  const statusLabel =
                    item.resolutionStatus === 'scope_dependent'
                      ? 'Scope / context difference'
                      : item.resolutionStatus === 'superseded'
                        ? 'Superseded by newer data'
                        : 'Unresolved conflict';
                  return (
                    <div key={idx} className="py-4 space-y-2.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold text-slate-200 print-text-dark text-sm">
                          {item.topic}
                        </p>
                        <span className="font-mono text-[11px] text-amber-300">{statusLabel}</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-slate-300 print-text-muted">
                        <div className="rounded-lg border border-slate-800/80 bg-[#060913]/65 p-3 space-y-1">
                          <p>
                            <span className="font-semibold text-slate-200 print-text-dark">
                              Position A:{' '}
                            </span>
                            {item.positionA}
                          </p>
                          {posASrcs.length > 0 && (
                            <div className="font-mono tabular-nums text-[11px]">
                              <span className="font-sans text-slate-400 mr-1">Sources:</span>
                              {posASrcs.map((sIdx) => (
                                <button
                                  key={sIdx}
                                  type="button"
                                  onClick={() => scrollToElement(`ref-${sIdx}`)}
                                  className="mr-1.5 text-cyan-300 hover:underline"
                                >
                                  [#{sIdx}]
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="rounded-lg border border-slate-800/80 bg-[#060913]/65 p-3 space-y-1">
                          <p>
                            <span className="font-semibold text-slate-200 print-text-dark">
                              Position B:{' '}
                            </span>
                            {item.positionB}
                          </p>
                          {posBSrcs.length > 0 && (
                            <div className="font-mono tabular-nums text-[11px]">
                              <span className="font-sans text-slate-400 mr-1">Sources:</span>
                              {posBSrcs.map((sIdx) => (
                                <button
                                  key={sIdx}
                                  type="button"
                                  onClick={() => scrollToElement(`ref-${sIdx}`)}
                                  className="mr-1.5 text-cyan-300 hover:underline"
                                >
                                  [#{sIdx}]
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      {fallbackSrcs.length > 0 && (
                        <div className="font-mono tabular-nums text-[11px] text-slate-400">
                          <span className="font-sans mr-1">Cited Sources:</span>
                          {fallbackSrcs.map((sIdx) => (
                            <button
                              key={sIdx}
                              type="button"
                              onClick={() => scrollToElement(`ref-${sIdx}`)}
                              className="mr-1.5 text-cyan-300 hover:underline"
                            >
                              [#{sIdx}]
                            </button>
                          ))}
                        </div>
                      )}
                      <p className="text-slate-400 print-text-muted">{item.assessment}</p>
                    </div>
                  );
                })}
              </div>
            ) : report.contradictoryFindings.length === 0 ? (
              <p className="text-sm text-slate-400 print-text-muted">
                No direct empirical contradictions were identified across the retrieved sources.
              </p>
            ) : (
              <ul className="list-disc list-inside space-y-2 text-sm text-slate-300 print-text-dark">
                {report.contradictoryFindings.map((item, idx) => (
                  <li key={idx} className="leading-relaxed">
                    {item}
                  </li>
                ))}
              </ul>
            )}

            {report.uncertainties && report.uncertainties.length > 0 && (
              <div className="pt-2 space-y-2">
                <h3 className="text-sm font-semibold text-slate-200 print-text-dark">
                  Key Uncertainties
                </h3>
                <ul className="list-disc list-inside space-y-1.5 text-sm text-slate-300 print-text-dark">
                  {report.uncertainties.map((u, idx) => (
                    <li key={idx}>{u}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* 8. Critic Assessment, Research Gaps & Limitations */}
          <section id="sec-critic" className="space-y-4 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Critic Assessment, Gaps &amp; Limitations
            </h2>
            {report.criticalAssessment && (
              <p className="text-sm leading-relaxed text-slate-300 print-text-muted max-w-[75ch]">
                {report.criticalAssessment}
              </p>
            )}
            {researchGaps.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-200 print-text-dark">
                  Identified Research Gaps
                </h3>
                <ul className="list-disc list-inside space-y-1.5 text-sm text-slate-300 print-text-dark">
                  {researchGaps.map((gap, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {gap}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {report.limitations.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-200 print-text-dark">
                  Scope &amp; Evidence Limitations
                </h3>
                <ul className="list-disc list-inside space-y-1.5 text-sm text-slate-300 print-text-dark">
                  {report.limitations.map((lim, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {lim}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* 9. Conclusions & Recommendations */}
          <section id="sec-recommendations" className="space-y-4 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Conclusions &amp; Recommendations
            </h2>
            <p className="text-sm sm:text-base leading-relaxed text-slate-200 print-text-dark whitespace-pre-line max-w-[75ch]">
              {report.conclusion}
            </p>
            {recommendations.length > 0 && (
              <div className="pt-2 space-y-2">
                <h3 className="text-sm font-semibold text-slate-200 print-text-dark">
                  Actionable Recommendations
                </h3>
                <ul className="list-disc list-inside space-y-2 text-sm text-slate-300 print-text-dark">
                  {recommendations.map((rec, idx) => (
                    <li key={idx} className="leading-relaxed">
                      {rec}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* 10. Complete Source References */}
          <section id="sec-references" className="space-y-4 border-t border-slate-800/80 pt-8 scroll-mt-24">
            <h2 className="font-display text-xl font-semibold text-slate-100 print-text-dark">
              Complete Source References ({report.references.length})
            </h2>
            <ol className="space-y-3 text-xs">
              {report.references.map((ref) => {
                const sourceDoc = evidence?.sources.find((s) => s.index === ref.index);
                const safeUrl = isSafeExternalHref(ref.url);
                return (
                  <li
                    key={ref.index}
                    id={`ref-${ref.index}`}
                    className="rounded-lg border border-slate-800/75 bg-[#060913]/75 p-3.5 space-y-1 scroll-mt-24"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {safeUrl ? (
                        <a
                          href={ref.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 font-medium text-cyan-300 hover:text-cyan-200 hover:underline"
                        >
                          <span className="font-mono tabular-nums">[#{ref.index}]</span>
                          <span>{ref.title}</span>
                          <ExternalLink className="w-3 h-3 shrink-0 no-print" aria-hidden="true" />
                        </a>
                      ) : (
                        <span className="font-medium text-slate-300">
                          <span className="font-mono tabular-nums">[#{ref.index}]</span> {ref.title}
                        </span>
                      )}
                      <span className="text-slate-400">
                        {ref.domain}
                        {ref.publishedDate ? ` · ${ref.publishedDate}` : ''}
                        {sourceDoc
                          ? ` · ${
                              sourceDoc.provider === 'tavily'
                                ? 'Tavily Search'
                                : sourceDoc.provider === 'open_web_api'
                                  ? 'OpenAlex / Wikipedia'
                                  : 'Google Search Grounding'
                            }`
                          : ''}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-slate-500 break-all">{ref.url}</p>
                  </li>
                );
              })}
            </ol>
          </section>
        </article>
      </div>
    </main>
  );
}
