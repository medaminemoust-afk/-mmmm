import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Last line of defence: a crash inside one screen must never blank the whole player.
 * The library lives in localStorage, so a reload always brings the music back.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[vibe] Screen crashed:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty-state crash-screen" role="alert">
        <h2>Something broke on this screen</h2>
        <p>Your library and your playlists are saved on this device. Reload to carry on where you left off.</p>
        <pre className="crash-detail">{this.state.error.message || 'Unknown error'}</pre>
        <button className="primary-button" onClick={() => window.location.reload()}>Reload vibe</button>
      </div>
    );
  }
}
