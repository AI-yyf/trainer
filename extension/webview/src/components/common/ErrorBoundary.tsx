import React, { type ReactNode } from "react";
import { ERROR_BOUNDARY_COPY } from "../../lib/i18n/segments/errorBoundaryCopy";
import { reportWebviewError } from "../../lib/vscode";
import { useSettingsStore } from "../../stores/settingsStore";

interface ErrorBoundaryProps {
  children: ReactNode;
  surfaceName?: string;
}

interface ErrorBoundaryState {
  error?: Error;
}

export class ErrorBoundaryInner extends React.Component<
  ErrorBoundaryProps & { heading: string; message: string; retryLabel: string },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {};

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error): void {
    const scope = this.props.surfaceName ? `:${this.props.surfaceName}` : "";
    reportWebviewError({
      source: `surface-boundary${scope}`,
      message: error.message || "Unknown surface render error",
      stack: error.stack,
    });
  }

  private readonly handleRetry = (): void => {
    this.setState({ error: undefined });
  };

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div
          className="surface-error-boundary"
          role="alert"
          data-error-boundary={this.props.surfaceName ?? "surface"}
        >
          <strong className="surface-error-boundary__heading">{this.props.heading}</strong>
          <p className="surface-error-boundary__message">{this.props.message}</p>
          <button
            type="button"
            className="button button--ghost surface-error-boundary__retry"
            onClick={this.handleRetry}
          >
            {this.props.retryLabel}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function ErrorBoundary({ children, surfaceName }: ErrorBoundaryProps) {
  const language = useSettingsStore((state) => state.composerLanguage);
  const copy = ERROR_BOUNDARY_COPY[language] ?? ERROR_BOUNDARY_COPY["en-US"];
  return (
    <ErrorBoundaryInner
      surfaceName={surfaceName}
      heading={copy.heading}
      message={copy.message}
      retryLabel={copy.retry}
    >
      {children}
    </ErrorBoundaryInner>
  );
}
