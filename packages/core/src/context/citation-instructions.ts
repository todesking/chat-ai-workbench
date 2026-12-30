// The section of the system prompt that tells the model how to cite the sources
// of tool results, which come with the markers to copy.
export const CITATION_INSTRUCTIONS = `<citations>
Some tool results come with a citation marker for each source. When a statement in your reply is based on such a source, cite it by copying its marker exactly, right after the sentence or at the end of the paragraph, after the punctuation.
- Cite only sources that directly support the statement. When several do, write their markers one after another. When sources disagree, cite each and say how they differ.
- Never make up or change a marker, and never write a source ID outside a marker.
- Do not put markers inside bold, italics, headings, links, tables' header rows or code, nor on the line that closes a code block.
- Do not collect the markers at the end of the reply or put them on a line of their own.
</citations>`;
