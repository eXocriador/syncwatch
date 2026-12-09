import { lazyScreen } from './ui/screen';

// Every screen is its own chunk, the shell included: the entry holds React, the router and the start-up in main.tsx,
// which fetches the shell and the first screen's chunks together with its data. router.tsx `load` starts a screen's
// chunk beside its data and `resolve` waits for both, so a switch never draws a blank frame. A new screen is a line
// here, a branch in `load` and a row in `CHUNKS`.
export const Shell = lazyScreen(() => import('./App'));
export const Dashboard = lazyScreen(async () => ({ default: (await import('./pages/Home')).Dashboard }));
export const Profile = lazyScreen(async () => ({ default: (await import('./pages/Home')).Profile }));
export const Admin = lazyScreen(async () => ({ default: (await import('./pages/Admin')).Admin }));
export const RoomPage = lazyScreen(async () => ({ default: (await import('./pages/Entry')).RoomPage }));
export const JoinPage = lazyScreen(async () => ({ default: (await import('./pages/Entry')).JoinPage }));
export const WatchPage = lazyScreen(async () => ({ default: (await import('./pages/Entry')).WatchPage }));
export const Login = lazyScreen(async () => ({ default: (await import('./pages/Entry')).Login }));
export const Gone = lazyScreen(async () => ({ default: (await import('./pages/Entry')).Gone }));
export const NotFound = lazyScreen(async () => ({ default: (await import('./pages/Entry')).NotFound }));
export const ErrorScreen = lazyScreen(async () => ({ default: (await import('./pages/Entry')).ErrorScreen }));
// The room itself (player shell, chat, voice), drawn by the room, join and watch screens.
export const RoomView = lazyScreen(async () => ({ default: (await import('./room/RoomView')).RoomView }));
