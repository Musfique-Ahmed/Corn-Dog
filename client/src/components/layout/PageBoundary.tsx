import { Component, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { reloadIfOnline, serverAnswers } from '@/lib/pageLoad';

interface Props {
  children: ReactNode;
  /** Opening another page (a new value) clears the message. */
  page?: string;
  /** Shown instead of the message, for parts the reader can do without. */
  fallback?: ReactNode;
}

interface State {
  failed: boolean;
  checking: boolean;
  offline: boolean;
}

/**
 * Keeps the app on screen when a page fails to load. Without it React
 * removes everything and leaves a blank window.
 */
export class PageBoundary extends Component<Props, State> {
  state: State = { failed: false, checking: false, offline: false };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true, checking: false, offline: !navigator.onLine };
  }

  // The browser can say "online" on a connection that leads nowhere.
  async componentDidCatch() {
    if (!(await serverAnswers())) this.setState({ offline: true });
  }

  componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.page !== this.props.page) this.setState({ failed: false });
  }

  // React remembers a failed page, so trying again means loading the app again.
  retry = async () => {
    this.setState({ checking: true });
    if (!(await reloadIfOnline())) this.setState({ checking: false, offline: true });
  };

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <EmptyState
        title="This page didn’t load"
        body={
          this.state.offline
            ? 'You seem to be offline. Check your connection, then try again.'
            : 'Something went wrong while opening it. Try again, or open another page.'
        }
        action={
          <Button loading={this.state.checking} onClick={this.retry}>
            Try again
          </Button>
        }
      />
    );
  }
}
