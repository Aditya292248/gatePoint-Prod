import React from 'react';
import { Modal, type ModalProps } from './Modal';

export type DrawerProps = ModalProps;

/**
 * Right-hand sheet for details and editing, such as a rule cell. Same behaviour as Dialog:
 * focus trap, Escape and the backdrop close it, focus returns to the trigger.
 */
export const Drawer: React.FC<DrawerProps> = (props) => <Modal variant="drawer" {...props} />;
