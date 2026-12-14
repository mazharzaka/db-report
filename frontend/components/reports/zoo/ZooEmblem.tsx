'use client';

import React from 'react';

interface ZooEmblemProps {
  className?: string;
}

export function ZooEmblem({ className = 'h-7 w-7' }: ZooEmblemProps) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="zooSuedeGlow" cx="50%" cy="45%" r="55%">
          <stop offset="0%" stopColor="#D9B08C" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#6B4226" stopOpacity="0.06" />
        </radialGradient>
      </defs>
      {/* Artistic Safari Paw & Cocoa Suede Crest */}
      <rect
        x="2.5"
        y="2.5"
        width="31"
        height="31"
        rx="9"
        fill="url(#zooSuedeGlow)"
        stroke="currentColor"
        strokeWidth="1.65"
        className="text-[#8B5A2B] dark:text-[#D9B08C]"
      />
      {/* Toe pads */}
      <ellipse
        cx="11"
        cy="12.5"
        rx="2.15"
        ry="2.95"
        transform="rotate(-14 11 12.5)"
        fill="currentColor"
        fillOpacity="0.32"
        stroke="currentColor"
        strokeWidth="1.35"
        className="text-[#6B4226] dark:text-[#E6C7A8]"
      />
      <ellipse
        cx="15.8"
        cy="9.8"
        rx="2.15"
        ry="3.05"
        transform="rotate(-4 15.8 9.8)"
        fill="currentColor"
        fillOpacity="0.32"
        stroke="currentColor"
        strokeWidth="1.35"
        className="text-[#6B4226] dark:text-[#E6C7A8]"
      />
      <ellipse
        cx="21.2"
        cy="10"
        rx="2.15"
        ry="3.05"
        transform="rotate(6 21.2 10)"
        fill="currentColor"
        fillOpacity="0.32"
        stroke="currentColor"
        strokeWidth="1.35"
        className="text-[#6B4226] dark:text-[#E6C7A8]"
      />
      <ellipse
        cx="25.5"
        cy="13"
        rx="2.05"
        ry="2.85"
        transform="rotate(16 25.5 13)"
        fill="currentColor"
        fillOpacity="0.32"
        stroke="currentColor"
        strokeWidth="1.35"
        className="text-[#6B4226] dark:text-[#E6C7A8]"
      />
      {/* Main paw pad */}
      <path
        d="M18 15.8C14.3 15.8 11.4 19.3 11.7 22.8C11.9 25.1 13.9 26.6 16.1 26.2C17.2 26 17.6 25.6 18 25.6C18.4 25.6 18.8 26 19.9 26.2C22.1 26.6 24.1 25.1 24.3 22.8C24.6 19.3 21.7 15.8 18 15.8Z"
        fill="currentColor"
        fillOpacity="0.38"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinejoin="round"
        className="text-[#7C4D2B] dark:text-[#F3E2D0]"
      />
    </svg>
  );
}
