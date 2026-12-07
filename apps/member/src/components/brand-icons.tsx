/**
 * Brand marks for social handles and support channels (owner's review notes, 7 Dec 2026: "show social handles with
 * their logos"). lucide 0.468 has no TikTok or WhatsApp mark, so all of them are drawn here; the Facebook, YouTube,
 * TikTok and WhatsApp paths are the website's (apps/website contact page). Marks are decorative: the platform's name
 * is always given as text or as the control's label next to them.
 *
 * `tone="brand"` uses each brand's colour (X and TikTok's dark parts follow the text colour, for dark mode);
 * `tone="current"` draws the mark in the text colour.
 */
import { Globe } from 'lucide-react';
import type { SocialPlatform } from '@fh/shared';

export type BrandName = SocialPlatform | 'whatsapp';

type Props = { name: BrandName; size?: number; tone?: 'brand' | 'current'; className?: string };

const COLOURS: Record<Exclude<BrandName, 'website' | 'x' | 'tiktok'>, string> = {
  facebook: '#1877F2',
  instagram: '#E4405F',
  linkedin: '#0A66C2',
  youtube: '#FF0000',
  whatsapp: '#25D366',
};

const TIKTOK = 'M16.7 2c.2 2.5 1.6 4 4.3 4.2v3.5a9 9 0 0 1-4.3-1.3v7.7a6.6 6.6 0 1 1-5.7-6.6v3.6a3.1 3.1 0 1 0 2.2 3V2h3.5Z';

export function BrandIcon({ name, size = 18, tone = 'brand', className }: Props) {
  if (name === 'website') return <Globe size={size} aria-hidden="true" className={className} />;
  const fill = tone === 'brand' && name !== 'x' && name !== 'tiktok' ? COLOURS[name] : 'currentColor';
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={['m-brand-icon', className].filter(Boolean).join(' ')}
      data-brand={name}
    >
      {name === 'facebook' && (
        <path
          fill={fill}
          d="M22 12.06C22 6.5 17.52 2 12 2S2 6.5 2 12.06c0 5.02 3.66 9.18 8.44 9.94v-7.03H7.9v-2.91h2.54V9.84c0-2.52 1.49-3.91 3.77-3.91 1.09 0 2.23.2 2.23.2v2.47h-1.26c-1.24 0-1.62.78-1.62 1.57v1.89h2.77l-.44 2.91h-2.33V22C18.34 21.24 22 17.08 22 12.06Z"
        />
      )}
      {name === 'youtube' && (
        <path
          fill={fill}
          d="M23 12s0-3.6-.46-5.33a2.78 2.78 0 0 0-1.95-1.96C18.88 4.25 12 4.25 12 4.25s-6.88 0-8.59.46a2.78 2.78 0 0 0-1.95 1.96C1 8.4 1 12 1 12s0 3.6.46 5.33a2.78 2.78 0 0 0 1.95 1.96c1.71.46 8.59.46 8.59.46s6.88 0 8.59-.46a2.78 2.78 0 0 0 1.95-1.96C23 15.6 23 12 23 12ZM9.75 15.5v-7l6 3.5-6 3.5Z"
        />
      )}
      {name === 'whatsapp' && (
        <path
          fill={fill}
          d="M20.5 3.5A11.8 11.8 0 0 0 12.1 0C5.5 0 .2 5.3.2 11.9c0 2.1.6 4.2 1.6 6L0 24l6.3-1.7a12 12 0 0 0 5.8 1.5h.1A11.9 11.9 0 0 0 24 11.9c0-3.2-1.2-6.2-3.5-8.4ZM12.1 21.8a9.8 9.8 0 0 1-5-1.4l-.4-.2-3.7 1 1-3.6-.3-.4a9.9 9.9 0 1 1 8.4 4.6Zm5.4-7.4c-.3-.2-1.8-.9-2.1-1-.3-.1-.5-.2-.7.2l-1 1.2c-.2.2-.4.2-.7.1a8.1 8.1 0 0 1-4-3.5c-.3-.4.3-.4.9-1.6.1-.2.1-.4 0-.6l-.9-2.1c-.2-.5-.5-.5-.7-.5h-.6c-.2 0-.6.1-.9.4-.3.3-1.2 1.1-1.2 2.8s1.2 3.3 1.4 3.5c.2.2 2.4 3.7 5.8 5.1 2.2.9 3 1 4.1.8.7-.1 1.8-.7 2.1-1.4.3-.7.3-1.3.2-1.4-.1-.2-.3-.3-.6-.4Z"
        />
      )}
      {name === 'instagram' && (
        <g fill="none" stroke={fill} strokeWidth={2} strokeLinecap="round">
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4.2" />
          <circle cx="17.4" cy="6.6" r=".6" fill={fill} />
        </g>
      )}
      {name === 'linkedin' && (
        <path
          fill={fill}
          d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13ZM7.12 20.45H3.56V9h3.56v11.45ZM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0Z"
        />
      )}
      {name === 'x' && (
        <path
          fill={fill}
          d="M18.9 1.15h3.68l-8.04 9.19L24 22.85h-7.4l-5.8-7.58-6.63 7.58H.48l8.6-9.83L0 1.15h7.59l5.24 6.93 6.07-6.93Zm-1.29 19.5h2.04L6.48 3.24H4.3l13.31 17.41Z"
        />
      )}
      {name === 'tiktok' &&
        (tone === 'brand' ? (
          <>
            <path fill="#25F4EE" transform="translate(-.7,-.5)" d={TIKTOK} />
            <path fill="#FE2C55" transform="translate(.7,.5)" d={TIKTOK} />
            <path fill="currentColor" d={TIKTOK} />
          </>
        ) : (
          <path fill="currentColor" d={TIKTOK} />
        ))}
    </svg>
  );
}
