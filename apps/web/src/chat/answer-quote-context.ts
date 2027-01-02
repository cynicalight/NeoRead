import { createContext, useContext } from "react";

/** Quotes a rendered assistant block (e.g. a Mermaid or SVG diagram) into the active chat composer. */
export const AnswerQuoteContext = createContext<
  ((quote: string) => void) | undefined
>(undefined);

export const useAnswerQuote = () => useContext(AnswerQuoteContext);
