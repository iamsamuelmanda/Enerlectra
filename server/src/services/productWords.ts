/** "batteries" finds a battery and "inverters" an inverter. */
export const productStem = (word: string) => word.replace(/(?<=.{3})(?:ies|y|s)$/i, '');
