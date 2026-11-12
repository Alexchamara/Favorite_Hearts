/**
 * Runs before any other module of the admin site (it is main.tsx's first import, and imports run in order):
 * the Trusted Types default policy (lib/trusted-types.ts), and Zod told never to try compiling code, so nothing even
 * probes the eval the admin policy refuses.
 */
import { config } from 'zod';
import { installTrustedTypes } from './lib/trusted-types';

config({ jitless: true });
installTrustedTypes();
