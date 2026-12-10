// The Dropbox condition presets: "Only these folders" (where a call reads or writes), "Only move into
// these folders" and "Never share publicly". Each one is an ordinary grid condition row on a fact the
// gateway derives (see actions.ts): the folder comes from Dropbox's own lowercase path, and whether a
// link is public counts a public link the file already has, so an agent cannot get around a rule by
// changing the case of a path or by leaving the audience out (Dropbox's default is public).
import type { ConditionPreset } from "../types.js";

// derived.top_folder is lowercase ("/work"), and `not_in` compares whole values, so "/work-archive" is
// not "/work". The admin's entries are lowercased to match.
export const ONLY_FOLDERS_PRESET: ConditionPreset = {
  id: "only_folders",
  label: "Only these folders",
  description:
    "Refuses anything outside these top-level folders, including the Dropbox root. You can change the condition to Ask once it is added.",
  field: "derived.top_folder",
  operator: "not_in",
  effect: "BLOCK",
  entryLabel: "Top-level folders, such as /work",
  sentences: {
    BLOCK: "Can only use {values}",
    ASK: "Will ask you before using a folder other than {values}",
    ALLOW: "Won't ask before using a folder other than {values}",
  },
};

// The destination of a move, so a file cannot leave the allowed folders by being moved out of them.
export const ONLY_DESTINATION_FOLDERS_PRESET: ConditionPreset = {
  id: "only_destination_folders",
  label: "Only move into these folders",
  description: "Refuses a move into any other top-level folder. You can change the condition to Ask once it is added.",
  field: "derived.to_top_folder",
  operator: "not_in",
  effect: "BLOCK",
  entryLabel: "Top-level folders, such as /work",
  sentences: {
    BLOCK: "Can only move files into {values}",
    ASK: "Will ask you before moving a file into a folder other than {values}",
    ALLOW: "Won't ask before moving a file into a folder other than {values}",
  },
};

export const NEVER_PUBLIC_LINK_PRESET: ConditionPreset = {
  id: "never_public_link",
  label: "Never share publicly",
  description:
    "Refuses a link anyone could open, including when the file already has one. Team-only links are still allowed.",
  field: "derived.link_is_public",
  operator: "equals",
  value: true,
  effect: "BLOCK",
  sentences: {
    BLOCK: "Blocked from creating a link anyone can open",
    ASK: "Will ask you before creating a link anyone can open",
    ALLOW: "Won't ask before creating a link anyone can open",
  },
};
