/** The terminal's options: the keys it binds, and the controls a key can be bound to. */

/** One of the terminal's controls. */
export interface Control {
  readonly id: (typeof controls)[keyof typeof controls]["id"];
}

/** What a key does: a control, or text the terminal types into an empty input and sends. */
export type Binding = Control | `/${string}`;

/** What the terminal is given besides the Configuration it runs. */
export interface TerminalOptions {
  /**
   * Each key, written in lowercase as its modifiers, in the order `ctrl`, `alt`, `shift`, then one
   * key name, joined by `+`: a letter `a`-`z`, a digit `0`-`9`, `enter`, `escape`, `tab`, `space`,
   * `backspace`, `delete`, `up`, `down`, `left`, `right`, `home`, `end`, `pageup`, `pagedown` or
   * `f1`-`f12`; and what it does. There are no default keys. When the terminal opens it refuses a
   * key written otherwise, a key it keeps for itself, and keys of which none sends the input.
   */
  readonly keys: Readonly<Record<string, Binding>>;
}

const control = <Id extends string>(id: Id) => ({ id });

/** The terminal's controls, as `terminal.submit`, `terminal.newline` and `terminal.interrupt`. */
export const controls = {
  /** Sends the input. */
  submit: control("mitome/terminal/submit"),
  /** Starts a new line in the input. */
  newline: control("mitome/terminal/newline"),
  /** Interrupts what the terminal is running, such as a Turn. */
  interrupt: control("mitome/terminal/interrupt"),
};

const keyName =
  "(?:[a-z0-9]|enter|escape|tab|space|backspace|delete|up|down|left|right|home|end|pageup|pagedown|f(?:[1-9]|1[0-2]))";

/** The one notation a key is written in. */
export const keyNotation = new RegExp(`^(?:ctrl\\+)?(?:alt\\+)?(?:shift\\+)?${keyName}$`);
