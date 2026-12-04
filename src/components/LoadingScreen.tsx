import { NexusLogo } from './NexusLogo';

interface LoadingScreenProps {
  title?: string;
  subtitle?: string;
}

export function LoadingScreen({
  title = 'Restoring Research Workspace',
  subtitle = 'Synchronizing saved sessions, agent checkpoints, and system health.',
}: LoadingScreenProps) {
  return (
    <main className="mx-auto max-w-3xl px-4 sm:px-6 py-20">
      <div className="nexus-panel rounded-2xl p-8 sm:p-10 text-center space-y-5">
        <div className="inline-flex items-center justify-center">
          <NexusLogo size="xl" animated />
        </div>
        <div className="space-y-1.5">
          <h1 className="font-display text-lg sm:text-xl font-semibold text-slate-100">
            {title}
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 max-w-md mx-auto leading-relaxed">
            {subtitle}
          </p>
        </div>
      </div>
    </main>
  );
}
