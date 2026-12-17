import { Component, type ErrorInfo, type ReactNode } from "react";
import { ArrowCounterClockwise, Graph } from "@phosphor-icons/react";
import { Button } from "./controls";

interface Props {
  /** Shown in the message, e.g. "Globe" */
  name: string;
  /** When this changes (another case is opened), a caught error is cleared */
  resetKey?: string;
  onLeave?: () => void;
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Keeps one broken view from taking the whole window down. Switching view remounts it, and
 * opening another case clears the error through resetKey.
 */
export class ViewBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.props.name}]`, error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="dot-field-fade absolute inset-0 grid place-items-center">
        <div className="floating flex w-[380px] flex-col gap-3 rounded-card p-5">
          <p className="display text-lead text-ink">The {this.props.name.toLowerCase()} could not be drawn</p>
          <p className="text-body text-ink-2">
            Something in this case is in a shape this view does not expect. Your data is untouched. Try again, or switch to another view.
          </p>
          <p className="ident truncate text-micro text-ink-4" title={error.message}>
            {error.message}
          </p>
          <div className="flex gap-2 pt-1">
            <Button tone="primary" size="sm" icon={ArrowCounterClockwise} onClick={() => this.setState({ error: null })}>
              Try again
            </Button>
            {this.props.onLeave && (
              <Button tone="plain" size="sm" icon={Graph} onClick={this.props.onLeave}>
                Open the board
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
