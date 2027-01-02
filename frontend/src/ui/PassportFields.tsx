// A passport's number and expiry date (ADR-0249), the same on the upload form and the edit form.
import { useId } from 'react';
import { MAX_DOCUMENT_NUMBER_LENGTH } from '@waypoint/shared';
import { passportExpiry } from '../lib/documents';
import { t } from '../i18n/he';
import { DateField } from './primitives/DateField';
import { Field } from './primitives/Field';
import './passport.css';

export interface PassportValues {
  number: string;
  expiresOn: string;
}

export function PassportFields({
  value,
  onChange,
  tripEnd,
  numberOff = false,
}: {
  value: PassportValues;
  onChange: (value: PassportValues) => void;
  tripEnd: string;
  /** The saved number could not be fetched, so there is nothing to edit. */
  numberOff?: boolean;
}) {
  const numberId = useId();
  const dateId = useId();
  const words = t.docs.passport;
  const expiry = passportExpiry(value.expiresOn, tripEnd);
  return (
    <>
      <div className="pp-two">
        <Field label={words.number} htmlFor={numberId}>
          <input
            id={numberId}
            value={value.number}
            onChange={(e) => onChange({ ...value, number: e.target.value })}
            placeholder={numberOff ? words.numberUnavailable : words.optional}
            disabled={numberOff}
            maxLength={MAX_DOCUMENT_NUMBER_LENGTH}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
          />
        </Field>
        <Field label={words.expiresOn} htmlFor={dateId}>
          <DateField
            id={dateId}
            value={value.expiresOn}
            onChange={(expiresOn) => onChange({ ...value, expiresOn })}
            placeholder={words.optional}
          />
        </Field>
      </div>
      {expiry !== 'fine' && (
        <p className="pp-warn" role="status">
          {expiry === 'soon' ? words.soon : words.beforeEnd}
        </p>
      )}
    </>
  );
}
