import { useSyncExternalStore } from 'react';
import { getRequestActivity, subscribeRequestActivity } from '../utils/requestActivity';

const RequestActivity = () => {
  const activities = useSyncExternalStore(subscribeRequestActivity, getRequestActivity);
  const latest = activities.at(-1);

  return (
    <div role="status" className="fixed bottom-5 left-4 z-[150] pointer-events-none sm:left-6">
      {latest && (
        <div className="rounded-full bg-gray-900 px-4 py-2 text-sm font-semibold text-white shadow-lg">
          {latest.label}
        </div>
      )}
    </div>
  );
};

export default RequestActivity;
