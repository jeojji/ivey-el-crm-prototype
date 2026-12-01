/// <reference types="vite/client" />

// mammoth (Word .docx reader) ships without TypeScript types; only what the app uses is declared.
declare module 'mammoth/mammoth.browser.js' {
  interface Result { value: string; messages: { type: string; message: string }[] }
  const mammoth: {
    extractRawText(input: { arrayBuffer: ArrayBuffer }): Promise<Result>;
    convertToHtml(input: { arrayBuffer: ArrayBuffer }): Promise<Result>;
  };
  export default mammoth;
}
