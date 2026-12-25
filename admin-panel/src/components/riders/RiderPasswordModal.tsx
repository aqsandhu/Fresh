import { errorView } from '@/lib/caughtError';
import React, { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { riderService } from '@/services/rider.service';
import type { Rider } from '@/types';

const MIN = 8;
// No 0/O, 1/l/I: the password is read out on the phone.
const LETTERS = 'abcdefghjkmnpqrstuvwxyz';
const DIGITS = '23456789';

/** An easy one to say aloud: 5 letters + 4 digits, from the browser's secure random source. */
export function makeRiderPassword(): string {
  const pick = (set: string, count: number) =>
    Array.from(crypto.getRandomValues(new Uint32Array(count)), (n) => set[n % set.length]).join('');
  return pick(LETTERS, 5) + pick(DIGITS, 4);
}

interface Props {
  rider: Rider;
  onClose: () => void;
}

/** Give a rider a new password. The old one can never be shown — nobody has it. */
export const RiderPasswordModal: React.FC<Props> = ({ rider, onClose }) => {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  const save = useMutation({
    mutationFn: () => {
      const data = new FormData();
      data.append('password', password);
      return riderService.updateRider(rider.id, data);
    },
    onSuccess: () => {
      setSaved(true);
      queryClient.invalidateQueries({ queryKey: ['riders'] });
    },
    onError: (e: unknown) => setError(errorView(e)?.message || 'Could not change the password'),
  });

  const submit = () => {
    if (password.length < MIN || password !== password.trim()) {
      setError(`At least ${MIN} characters, with no space at the start or end`);
      return;
    }
    setError('');
    save.mutate();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      toast.success('Password copied');
    } catch {
      toast.error('Could not copy — please write it down');
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Password — ${rider.fullName}`}
      size="sm"
      footer={
        <div className="flex justify-end gap-2 w-full">
          {saved ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose}>Cancel</Button>
              <Button onClick={submit} isLoading={save.isPending} leftIcon={<KeyRound className="w-4 h-4" />}>Change password</Button>
            </>
          )}
        </div>
      }
    >
      {saved ? (
        <div className="space-y-3" role="status">
          <p className="text-sm text-green-800 bg-green-50 rounded-lg p-3">
            Password changed. {rider.fullName} is signed out of the rider app and must sign in with the new one.
          </p>
          <div className="flex items-center justify-between gap-3 border rounded-lg p-3">
            <code className="text-lg font-semibold break-all">{password}</code>
            <Button size="sm" variant="outline" onClick={copy} leftIcon={<Copy className="w-4 h-4" />}>Copy</Button>
          </div>
          <p className="text-sm text-gray-600">Tell the rider now on {rider.phone}. It is not shown again after you close this.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {rider.passwordResetRequestedAt && (
            <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-3">
              This rider asked for a new password from the sign-in screen. Anyone can type a phone number there, so call{' '}
              <strong>{rider.phone}</strong> and make sure it is really the rider.
            </p>
          )}
          <Input
            label="New password"
            type="text"
            autoComplete="off"
            value={password}
            onChange={(e) => { setPassword(e.target.value); setError(''); }}
            error={error}
          />
          <Button size="sm" variant="outline" onClick={() => { setPassword(makeRiderPassword()); setError(''); }} leftIcon={<RefreshCw className="w-4 h-4" />}>
            Make one for me
          </Button>
          <p className="text-sm text-gray-600">
            The rider is signed out at once. Deliveries and cash saved on the phone but not sent yet stay there and are sent after signing in.
          </p>
        </div>
      )}
    </Modal>
  );
};
