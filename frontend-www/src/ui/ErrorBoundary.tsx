import { Component, type ReactNode } from 'react';

/** The last line of defence: an unexpected error shows a short message and a reload, never a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="crash" role="alert" data-testid="crash">
        <div className="panel">
          <b>Something went wrong.</b>
          <p>The page hit an unexpected error. Reloading usually fixes it.</p>
          <button className="primary" onClick={() => location.reload()}>Reload</button>
        </div>
      </div>
    );
  }
}
