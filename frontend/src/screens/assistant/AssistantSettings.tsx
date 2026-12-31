// My account's one row about assistants (ADR-0245). The list has a page of its own.
import { useLocation, useNavigate } from 'react-router-dom';
import { assistantCopy } from '../../i18n/he-assistant';
import { useAssistantConnections } from '../../lib/useAssistantConnections';
import { ASSISTANTS_PATH } from '../../state/nav-state';
import { NavArrow } from '../../ui/NavArrow';
import './assistant.css';

const copy = assistantCopy.connected;

export function AssistantSettings() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const { connections } = useAssistantConnections();
  return (
    <>
      <div className="set-sec-title">{copy.section}</div>
      <div className="set-card">
        <button
          type="button"
          className="id-row asst-link"
          onClick={() => navigate(`${ASSISTANTS_PATH}${search}`)}
        >
          <span className="lab">{copy.title}</span>
          <span className="val">{connections && copy.count(connections.length)}</span>
          <NavArrow variant="forward" />
        </button>
      </div>
      <div className="set-hint-block">{copy.rowHint}</div>
    </>
  );
}
