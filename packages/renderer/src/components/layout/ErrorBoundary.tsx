import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
  onGoHome?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[UI ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-full flex items-center justify-center p-8">
          <div className="max-w-lg w-full bg-[#0f1623] border border-rose-500/35 rounded-2xl p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-white">Something went wrong in this view</h2>
                <p className="text-xs text-slate-400 mt-1">
                  Your running Minecraft servers were not affected. You can retry or return to the Server Hub.
                </p>
              </div>
            </div>

            <pre className="bg-[#070a11] border border-white/10 rounded-xl p-3 text-[11px] font-mono text-rose-300 overflow-x-auto whitespace-pre-wrap">
              {this.state.error.message}
            </pre>

            <div className="flex items-center justify-end gap-2">
              {this.props.onGoHome && (
                <button
                  onClick={() => {
                    this.setState({ error: null });
                    this.props.onGoHome?.();
                  }}
                  className="px-3.5 py-2 rounded-xl text-xs font-medium bg-white/[0.06] hover:bg-white/10 border border-white/10 text-slate-200 flex items-center gap-1.5"
                >
                  <Home className="w-3.5 h-3.5" />
                  Server Hub
                </button>
              )}
              <button
                onClick={() => this.setState({ error: null })}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Retry View
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
