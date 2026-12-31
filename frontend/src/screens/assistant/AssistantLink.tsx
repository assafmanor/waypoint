// The picture on the connect and permission pages: the person's assistant, joined to Travelive.
import { AppMark } from '../../ui/AppMark';
import { Icon } from '../../ui/Icon';
import '../../ui/assistant-sheet.css';
import './assistant.css';

export function AssistantLink({ done = false }: { done?: boolean }) {
  return (
    <div className={`asst-pair${done ? ' is-done' : ''}`} aria-hidden="true">
      <span className="asst-pair-app">
        <AppMark />
      </span>
      <span className="asst-pair-line">
        {done ? (
          <Icon name="check" />
        ) : (
          <>
            <i />
            <i />
            <i />
          </>
        )}
      </span>
      <span className="assistant-mark">
        <Icon name="assistant" />
      </span>
    </div>
  );
}
