import React, { useId } from 'react';

export const BrandLogo: React.FC<{ size?: number; className?: string }> = ({ size = 32, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const faceId = `silverFace-${uid}`;
  const bevelId = `silverBevel-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 ${className}`}
      aria-label="AI Automation Platform mark"
    >
      <defs>
        <linearGradient id={faceId} x1="12" y1="8" x2="54" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="55%" stopColor="#E5E7EB" />
          <stop offset="100%" stopColor="#9CA3AF" />
        </linearGradient>
        <linearGradient id={bevelId} x1="8" y1="48" x2="48" y2="16" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#9CA3AF" />
          <stop offset="100%" stopColor="#FFFFFF" />
        </linearGradient>
      </defs>
      <path
        d="M30.4 9.5C31.2 7.8 33.6 7.8 34.4 9.5L53.8 49.8C54.5 51.3 53.4 53 51.8 53H41.8C40.7 53 39.7 52.3 39.2 51.3L32.4 36.2L26.9 48.2C26.2 49.7 24.7 50.7 23 50.7H12.4C10.8 50.7 9.7 49 10.4 47.5L30.4 9.5Z"
        fill={`url(#${faceId})`}
      />
      <path
        d="M20.5 38.5H39.5L36.2 45.2H17.2L20.5 38.5Z"
        fill={`url(#${bevelId})`}
      />
    </svg>
  );
};
