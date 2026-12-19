// "Check your email": shown after a sign-up on a gateway that sends email, and when signing in is
// refused because the address is not confirmed yet. The emailed link confirms it and signs in. The
// gateway gives the same answer for an address that already has an account (and emails it a sign-in
// and reset link instead), so the wording fits both.
import React, { useState } from 'react';
import { authApi } from '../../services/authApi';

type CheckEmailProps = {
  email: string;
  /** Kept with the new link, so opening it still goes back there (e.g. the consent screen). */
  returnTo?: string;
};

const CheckEmail: React.FC<CheckEmailProps> = ({ email, returnTo }) => {
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');

  const resend = async () => {
    setState('sending');
    try {
      await authApi.resendVerification(email, returnTo);
      setState('sent');
    } catch {
      setState('failed');
    }
  };

  return (
    <section aria-labelledby="check-email-heading" className="space-y-4">
      <h3 id="check-email-heading" className="text-xl font-semibold text-gp-fg-1">
        Check your email
      </h3>
      <p className="text-gray-300">
        We sent an email to <span className="font-medium text-gp-fg-1">{email}</span>. Open the link in it to confirm
        your address and sign in. The link works once.
      </p>
      <p className="text-sm text-gray-400">No email after a few minutes? Check your spam folder, or send a new link.</p>
      <button
        type="button"
        onClick={() => void resend()}
        disabled={state === 'sending'}
        className="rounded-xl border border-gp-muted/60 px-4 py-2 text-sm font-medium text-gp-fg-1 transition hover:border-gp-primary/60 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {state === 'sending' ? 'Sending…' : 'Send a new link'}
      </button>
      {state === 'sent' ? (
        <p role="status" className="text-sm text-emerald-200">
          A new link is on its way.
        </p>
      ) : null}
      {state === 'failed' ? (
        <p role="alert" className="text-sm text-red-200">
          Could not send a new link. Try again in a minute.
        </p>
      ) : null}
    </section>
  );
};

export default CheckEmail;
