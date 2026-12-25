import React, { useState, useSyncExternalStore } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import {
  getSoundState, MIN_VOLUME, setSoundEnabled, setSoundVolume, subscribeSound, testSound,
} from '@/lib/alarmSound';
import { allowDesktopNotices, desktopNoticeState } from '@/lib/desktopNotice';

const linkButton = 'text-xs font-medium text-primary-600 hover:text-primary-700';

/** Sound and pop-ups of THIS computer — a strip in the notification bell. */
export const SoundSettings: React.FC = () => {
  const { enabled, volume } = useSyncExternalStore(subscribeSound, getSoundState);
  const [notices, setNotices] = useState(desktopNoticeState);

  return (
    <div className="space-y-2 border-b border-gray-100 px-4 py-3">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => setSoundEnabled(!enabled)}
          aria-pressed={enabled}
          className={`inline-flex items-center gap-1 text-xs font-medium ${enabled ? 'text-green-700' : 'text-red-600'}`}
        >
          {enabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          Sound {enabled ? 'on' : 'off'}
        </button>
        <input
          type="range"
          aria-label="Sound volume"
          min={MIN_VOLUME}
          max={1}
          step={0.1}
          value={volume}
          disabled={!enabled}
          onChange={(e) => setSoundVolume(Number(e.target.value))}
          className="min-w-0 flex-1"
        />
        <button type="button" onClick={() => void testSound()} className={linkButton}>
          Test
        </button>
      </div>
      {notices === 'default' && (
        <button type="button" onClick={() => void allowDesktopNotices().then(setNotices)} className={linkButton}>
          Show new orders as pop-ups on this computer
        </button>
      )}
      {notices === 'denied' && (
        <p className="text-xs text-gray-500">Pop-ups are blocked in this browser&apos;s site settings.</p>
      )}
    </div>
  );
};
