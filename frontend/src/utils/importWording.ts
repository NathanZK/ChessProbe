/** The plain words of the Import page: periods, and what went wrong. */

const MONTH_ABBREVIATIONS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const PERIOD_SHORTCUTS = [1, 3, 6, 12] as const;
export const DEFAULT_PERIOD_MONTHS = 3;

const NO_ANSWER = "Chess.com didn't answer. Try again in a few minutes.";
const noPlayer = (name: string) => `Chess.com has no player called ${name}.`;

/** `YYYY-MM`, in UTC like the server's current month. */
const monthOf = (date: Date) => date.toISOString().slice(0, 7);

/** The month range "Last N months" asks for: the current month and the N - 1 before it. */
export function lastMonths(months: number, now: Date = new Date()): { fromDate: string; toDate: string } {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1));
  return { fromDate: monthOf(from), toDate: monthOf(now) };
}

const monthName = (value: string) => {
  const [year, month] = value.split('-');
  return `${MONTH_ABBREVIATIONS[Number(month) - 1]} ${year}`;
};

/** "in the last 3 months", "from Sep 2026 to Nov 2026", or '' for all time. */
export function periodWords(fromDate?: string | null, toDate?: string | null, now: Date = new Date()): string {
  if (!fromDate) return toDate ? `up to ${monthName(toDate)}` : '';
  if (!toDate) return `from ${monthName(fromDate)}`;
  const months = PERIOD_SHORTCUTS.find((count) => {
    const range = lastMonths(count, now);
    return range.fromDate === fromDate && range.toDate === toDate;
  });
  if (months) return `in the last ${months} ${months === 1 ? 'month' : 'months'}`;
  return `from ${monthName(fromDate)} to ${monthName(toDate)}`;
}

/** What a refused connect or start says when the refusal is not about Chess.com: never the server's code (J05). */
export const CONNECT_REFUSED = "We couldn't connect that account. Please try again.";
export const START_REFUSED = "We couldn't start the import. Please try again.";

/** The sentence for a refused connect or start that is about Chess.com, or `null` for any other refusal. */
export function chessComSentence(status: number, code: string | null, name: string): string | null {
  if (code === 'PLAYER_NOT_FOUND') return noPlayer(name);
  return status === 503 ? NO_ANSWER : null;
}

/** The sentence for a failed job's `failureReason`. */
export function failureSentence(reason: string | null | undefined, name: string): string {
  switch (reason) {
    case 'CHESS_COM_UNREACHABLE':
    case 'CHESS_COM_BUSY':
      return NO_ANSWER;
    case 'PLAYER_NOT_FOUND':
      return noPlayer(name);
    case 'INTERRUPTED':
      return 'The import stopped before it finished. Try again.';
    default:
      return 'Something went wrong with this import. Try again.';
  }
}

/** The speeds in the order a sentence names them. */
const SPEED_WORDS: Record<string, string> = { RAPID: 'Rapid', BLITZ: 'Blitz', CLASSICAL: 'Classical', BULLET: 'Bullet' };
export const ALL_SPEEDS = Object.keys(SPEED_WORDS);

const listed = (speeds: string[], last: 'or' | 'and') => {
  const words = ALL_SPEEDS.filter((speed) => speeds.includes(speed)).map((speed) => SPEED_WORDS[speed]);
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${last} ${words[words.length - 1]}`;
};

/**
 * What to say when an import found nothing, from the speeds the job searched: the sentence, and the label of the
 * button that searches the left-out speeds too (`null` when none was left out, or the job does not say).
 */
export function nothingFound(name: string, searched: string[] | undefined, period: string) {
  const left = searched?.length ? ALL_SPEEDS.filter((speed) => !searched.includes(speed)) : [];
  const games = searched?.length && left.length ? `${listed(searched, 'or')} games` : 'games';
  const excluded = left.length ? ` ${listed(left, 'and')} ${left.length === 1 ? 'was' : 'were'} not included.` : '';
  return {
    message: `No ${games} found for ${name}${period && ` ${period}`}.${excluded} Choose a longer period to widen the search.`,
    include: left.length ? `Include ${listed(left, 'and')} and import again` : null,
  };
}
