import React from 'react';
import * as RadixDialog from '@radix-ui/react-dialog';
import { Modal, type ModalProps } from './Modal';

export type DialogProps = ModalProps;

/** Centered modal for a short decision. Traps focus, closes on Escape, returns focus on close. */
export const Dialog: React.FC<DialogProps> = (props) => <Modal variant="dialog" {...props} />;

/** Closes the surrounding Dialog or Drawer; use with asChild around a Button. */
export const DialogClose = RadixDialog.Close;
