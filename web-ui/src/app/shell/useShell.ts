import { useOutletContext } from 'react-router-dom';
import type { ShellData } from '../data/types';

/** Workspace and user data the shell loaded, for pages rendered inside it. */
export const useShell = () => useOutletContext<ShellData>();
