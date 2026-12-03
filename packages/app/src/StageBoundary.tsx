import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

interface State {
  failed: boolean;
  /** Bumped on reload so the children mount afresh. */
  attempt: number;
}

/**
 * Catches a crash while drawing the canvas or the preview, so the rest of the app (the code
 * editor above all) stays usable, and offers to draw the canvas again.
 */
export class StageBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('The canvas crashed', error, info.componentStack);
  }

  reload = () => this.setState((s) => ({ failed: false, attempt: s.attempt + 1 }));

  render() {
    if (this.state.failed) return <StageError onReload={this.reload} />;
    return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>;
  }
}

function StageError({ onReload }: { onReload(): void }) {
  const { t } = useTranslation();
  return (
    <div className="stage-error" role="alert">
      <p>{t('canvasError.message')}</p>
      <button className="primary" onClick={onReload}>
        {t('canvasError.reload')}
      </button>
    </div>
  );
}
