import { useState } from 'react';
import { CONTROL_ICON } from '../../constants';
import { assistantCopy } from '../../i18n/he-assistant';
import { assistantAddress, assistantMay, assistantsAreOn } from '../../lib/assistant-access';
import { useAssistantConnections } from '../../lib/useAssistantConnections';
import { useAuth } from '../../state/auth-state';
import { Icon } from '../../ui/Icon';
import { FormError } from '../../ui/primitives/FormError';
import { useToast } from '../../ui/Toast';
import { AssistantScreen } from './AssistantScreen';
import './assistant.css';

const copy = assistantCopy.connect;

/** `/settings/assistants/connect`: the address to paste and the steps. Once something is
 *  connected, sentences to try come first. */
export default function ConnectAssistant() {
  const { me } = useAuth();
  return (
    // No children is the frame's own "not ready" state.
    <AssistantScreen title={copy.title}>{assistantsAreOn(me) && <Connect />}</AssistantScreen>
  );
}

function Connect() {
  const { me } = useAuth();
  const { connections } = useAssistantConnections();
  const names = (connections ?? [])
    .filter((c) => c.permissions.includes('read'))
    .map((c) => c.name);

  return (
    <>
      {names.length > 0 ? (
        <>
          <Examples names={names} />
          <div className="set-sec-title">{assistantCopy.connected.another}</div>
        </>
      ) : (
        <p className="asst-lead">{assistantMay(me, 'plans') ? copy.leadPlans : copy.leadRead}</p>
      )}
      <Address />
      <ol className="set-card asst-steps">
        {copy.steps.map((step) => (
          <li key={step.text}>
            <div>
              {step.text}
              {'hint' in step && <span className="asst-sub">{step.hint}</span>}
            </div>
          </li>
        ))}
      </ol>
      <div className="set-hint-block">{copy.limits}</div>
    </>
  );
}

function Address() {
  const toast = useToast();
  const [failed, setFailed] = useState(false);
  const address = assistantAddress();

  const copyAddress = () =>
    navigator.clipboard.writeText(address).then(
      () => {
        setFailed(false);
        toast(CONTROL_ICON.clipboard, copy.copied);
      },
      () => setFailed(true),
    );

  return (
    <section className="set-card asst-address" aria-labelledby="asst-address-title">
      <h2 id="asst-address-title">{copy.address}</h2>
      <bdi className="asst-url">{address}</bdi>
      {failed && <FormError>{copy.copyFailed}</FormError>}
      <button type="button" className="asst-primary" onClick={() => void copyAddress()}>
        <Icon name="clipboard" /> {copy.copy}
      </button>
    </section>
  );
}

function Examples({ names }: { names: string[] }) {
  const toast = useToast();
  const [failed, setFailed] = useState(false);
  const words = assistantCopy.examples;

  const copySentence = (sentence: string) =>
    navigator.clipboard.writeText(sentence).then(
      () => {
        setFailed(false);
        toast(CONTROL_ICON.clipboard, words.copied);
      },
      () => setFailed(true),
    );

  return (
    <section className="asst-examples" aria-labelledby="asst-examples-title">
      <h2 id="asst-examples-title">{words.title(names)}</h2>
      <p>{words.hint}</p>
      <div className="set-card">
        {words.sentences.map((sentence) => (
          <button
            key={sentence}
            type="button"
            className="asst-example"
            aria-label={words.copy(sentence)}
            onClick={() => void copySentence(sentence)}
          >
            <span>{sentence}</span>
            <Icon name="clipboard" />
          </button>
        ))}
      </div>
      {failed && <FormError>{assistantCopy.connect.copyFailed}</FormError>}
    </section>
  );
}
