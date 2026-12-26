import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RefreshCw } from 'lucide-react';
import { isDynamicImportError } from '../../utils/lazyWithRetry.ts';

interface RouteErrorBoundaryProps {
  /** Changing resetKey (e.g. current route + entity) automatically recovers on navigation */
  resetKey?: string;
  /** Optional custom heading override */
  title?: string;
  /** Optional callback to navigate safely back to dashboard home */
  onGoHome?: () => void;
  /** Optional fallback reset hook invoked when user clicks Retry */
  onRetry?: () => void;
  children: ReactNode;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  errorMessage: string;
}

export class RouteErrorBoundary extends Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  state: RouteErrorBoundaryState = {
    hasError: false,
    isChunkError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: unknown): RouteErrorBoundaryState {
    const chunkError = isDynamicImportError(error);
    const rawMsg =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : 'Unexpected screen error.';
    return {
      hasError: true,
      isChunkError: chunkError,
      errorMessage: chunkError
        ? 'A fresh app update or connection hiccup prevented this screen from loading.'
        : rawMsg || 'Unexpected screen error.',
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('RouteErrorBoundary caught view error:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: RouteErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({
        hasError: false,
        isChunkError: false,
        errorMessage: '',
      });
    }
  }

  private handleRetry = () => {
    if (this.state.isChunkError && typeof window !== 'undefined' && window.location) {
      window.location.reload();
      return;
    }
    this.setState({
      hasError: false,
      isChunkError: false,
      errorMessage: '',
    });
    this.props.onRetry?.();
  };

  private handleReload = () => {
    if (typeof window !== 'undefined' && window.location) {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const heading =
      this.props.title ||
      (this.state.isChunkError ? 'Screen update required' : 'Unable to load this screen');

    return (
      <section className="rd-route-error-shell view-container" role="alert" aria-live="assertive">
        <div className="rd-route-error-card">
          <div className="rd-route-error-icon" aria-hidden="true">
            <AlertTriangle size={26} />
          </div>
          <h2 className="rd-route-error-title">{heading}</h2>
          <p className="rd-route-error-copy">{this.state.errorMessage}</p>
          <div className="rd-route-error-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={this.handleRetry}
            >
              <RefreshCw size={15} />
              <span>{this.state.isChunkError ? 'Reload & Retry' : 'Try Again'}</span>
            </button>
            {!this.state.isChunkError && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={this.handleReload}
              >
                <RefreshCw size={15} />
                <span>Reload Page</span>
              </button>
            )}
            {this.props.onGoHome && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  this.setState({ hasError: false, isChunkError: false, errorMessage: '' });
                  this.props.onGoHome?.();
                }}
              >
                <Home size={15} />
                <span>Back to Dashboard</span>
              </button>
            )}
          </div>
        </div>
      </section>
    );
  }
}
