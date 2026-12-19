import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

function formatErrorMessage(err: Error): string {
  try {
    const parsed = JSON.parse(err.message) as {
      error?: string;
      operationType?: string;
      path?: string;
    };
    if (parsed && typeof parsed === 'object' && parsed.error) {
      if (parsed.error.toLowerCase().includes('permission') || parsed.error.includes('insufficient')) {
        return `Permission denied while trying to ${parsed.operationType || 'access'} ${
          parsed.path || 'your workspace data'
        }. Make sure your email is verified and security rules allow access.`;
      }
      return parsed.error;
    }
  } catch {
    // Plain error message
  }
  return err.message || 'An unexpected error occurred in the application.';
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: formatErrorMessage(error),
    };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Unhandled application error:', error, info.componentStack);
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-canvas text-ink flex items-center justify-center p-6">
          <div className="aw-card-3d max-w-md w-full p-6 space-y-4 text-center">
            <div className="w-11 h-11 rounded-xl bg-crit-soft border border-crit/30 text-crit flex items-center justify-center mx-auto">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-bold font-display text-ink">
                Something went wrong
              </h2>
              <p className="text-xs text-muted leading-relaxed break-words">
                {this.state.message}
              </p>
            </div>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="aw-btn-3d inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Try again
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
