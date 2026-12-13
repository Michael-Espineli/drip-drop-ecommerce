import { useEffect, useState } from 'react';

const MAX_TIMEOUT_MILLIS = 2_147_483_647;

export default function useCustomerLimitOverride(override) {
    const [, updateExpiration] = useState(0);
    const expiresAtMillis = override?.mode === 'until' ? override.expiresAtMillis : null;

    useEffect(() => {
        if (!Number.isSafeInteger(expiresAtMillis)) return undefined;

        let timeout;
        const checkExpiration = () => {
            const remaining = expiresAtMillis - Date.now();
            if (remaining <= 0) {
                updateExpiration(previous => previous + 1);
                return;
            }
            timeout = setTimeout(checkExpiration, Math.min(remaining, MAX_TIMEOUT_MILLIS));
        };
        checkExpiration();
        return () => clearTimeout(timeout);
    }, [expiresAtMillis]);

    return override?.mode === 'on' || (Number.isSafeInteger(expiresAtMillis) && expiresAtMillis > Date.now());
}
