// My account's one row about assistants (ADR-0245). The list has a page of its own.
import { useLocation, useNavigate } from 'react-router-dom';
import { assistantCopy } from '../../i18n/he-assistant';
import { ASSISTANTS_PATH } from '../../state/nav-state';

const copy = assistantCopy.connected;

export function AssistantSettings() {
  const navigate = useNavigate();
  const { search } = useLocation();
  return (
    <>
      <div className="set-sec-title">{copy.section}</div>
      <div className="set-card">
        <div className="id-row">
          <span className="lab">{copy.title}</span>
          <span className="val" />
          <button
            type="button"
            className="set-edit"
            onClick={() => navigate(`${ASSISTANTS_PATH}${search}`)}
          >
            {copy.manage}
          </button>
        </div>
      </div>
      <div className="set-hint-block">{copy.hintNone}</div>
    </>
  );
}
