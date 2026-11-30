/* eslint-disable */

// scripts/validator-dist-cli.mjs
import fs2 from "node:fs";
import os2 from "node:os";
import path2 from "node:path";
import process from "node:process";

// scripts/validator-dist.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// node_modules/.pnpm/jsonc-parser@3.3.1/node_modules/jsonc-parser/lib/esm/impl/scanner.js
function createScanner(text2, ignoreTrivia = false) {
  const len = text2.length;
  let pos = 0,
    value = "",
    tokenOffset = 0,
    token = 16,
    lineNumber = 0,
    lineStartOffset = 0,
    tokenLineStartOffset = 0,
    prevTokenLineStartOffset = 0,
    scanError = 0;
  function scanHexDigits(count, exact) {
    let digits = 0;
    let value2 = 0;
    while (digits < count || !exact) {
      let ch = text2.charCodeAt(pos);
      if (ch >= 48 && ch <= 57) {
        value2 = value2 * 16 + ch - 48;
      } else if (ch >= 65 && ch <= 70) {
        value2 = value2 * 16 + ch - 65 + 10;
      } else if (ch >= 97 && ch <= 102) {
        value2 = value2 * 16 + ch - 97 + 10;
      } else {
        break;
      }
      pos++;
      digits++;
    }
    if (digits < count) {
      value2 = -1;
    }
    return value2;
  }
  function setPosition(newPosition) {
    pos = newPosition;
    value = "";
    tokenOffset = 0;
    token = 16;
    scanError = 0;
  }
  function scanNumber() {
    let start = pos;
    if (text2.charCodeAt(pos) === 48) {
      pos++;
    } else {
      pos++;
      while (pos < text2.length && isDigit(text2.charCodeAt(pos))) {
        pos++;
      }
    }
    if (pos < text2.length && text2.charCodeAt(pos) === 46) {
      pos++;
      if (pos < text2.length && isDigit(text2.charCodeAt(pos))) {
        pos++;
        while (pos < text2.length && isDigit(text2.charCodeAt(pos))) {
          pos++;
        }
      } else {
        scanError = 3;
        return text2.substring(start, pos);
      }
    }
    let end = pos;
    if (
      pos < text2.length &&
      (text2.charCodeAt(pos) === 69 || text2.charCodeAt(pos) === 101)
    ) {
      pos++;
      if (
        (pos < text2.length && text2.charCodeAt(pos) === 43) ||
        text2.charCodeAt(pos) === 45
      ) {
        pos++;
      }
      if (pos < text2.length && isDigit(text2.charCodeAt(pos))) {
        pos++;
        while (pos < text2.length && isDigit(text2.charCodeAt(pos))) {
          pos++;
        }
        end = pos;
      } else {
        scanError = 3;
      }
    }
    return text2.substring(start, end);
  }
  function scanString() {
    let result = "",
      start = pos;
    while (true) {
      if (pos >= len) {
        result += text2.substring(start, pos);
        scanError = 2;
        break;
      }
      const ch = text2.charCodeAt(pos);
      if (ch === 34) {
        result += text2.substring(start, pos);
        pos++;
        break;
      }
      if (ch === 92) {
        result += text2.substring(start, pos);
        pos++;
        if (pos >= len) {
          scanError = 2;
          break;
        }
        const ch2 = text2.charCodeAt(pos++);
        switch (ch2) {
          case 34:
            result += '"';
            break;
          case 92:
            result += "\\";
            break;
          case 47:
            result += "/";
            break;
          case 98:
            result += "\b";
            break;
          case 102:
            result += "\f";
            break;
          case 110:
            result += "\n";
            break;
          case 114:
            result += "\r";
            break;
          case 116:
            result += "	";
            break;
          case 117:
            const ch3 = scanHexDigits(4, true);
            if (ch3 >= 0) {
              result += String.fromCharCode(ch3);
            } else {
              scanError = 4;
            }
            break;
          default:
            scanError = 5;
        }
        start = pos;
        continue;
      }
      if (ch >= 0 && ch <= 31) {
        if (isLineBreak(ch)) {
          result += text2.substring(start, pos);
          scanError = 2;
          break;
        } else {
          scanError = 6;
        }
      }
      pos++;
    }
    return result;
  }
  function scanNext() {
    value = "";
    scanError = 0;
    tokenOffset = pos;
    lineStartOffset = lineNumber;
    prevTokenLineStartOffset = tokenLineStartOffset;
    if (pos >= len) {
      tokenOffset = len;
      return (token = 17);
    }
    let code = text2.charCodeAt(pos);
    if (isWhiteSpace(code)) {
      do {
        pos++;
        value += String.fromCharCode(code);
        code = text2.charCodeAt(pos);
      } while (isWhiteSpace(code));
      return (token = 15);
    }
    if (isLineBreak(code)) {
      pos++;
      value += String.fromCharCode(code);
      if (code === 13 && text2.charCodeAt(pos) === 10) {
        pos++;
        value += "\n";
      }
      lineNumber++;
      tokenLineStartOffset = pos;
      return (token = 14);
    }
    switch (code) {
      // tokens: []{}:,
      case 123:
        pos++;
        return (token = 1);
      case 125:
        pos++;
        return (token = 2);
      case 91:
        pos++;
        return (token = 3);
      case 93:
        pos++;
        return (token = 4);
      case 58:
        pos++;
        return (token = 6);
      case 44:
        pos++;
        return (token = 5);
      // strings
      case 34:
        pos++;
        value = scanString();
        return (token = 10);
      // comments
      case 47:
        const start = pos - 1;
        if (text2.charCodeAt(pos + 1) === 47) {
          pos += 2;
          while (pos < len) {
            if (isLineBreak(text2.charCodeAt(pos))) {
              break;
            }
            pos++;
          }
          value = text2.substring(start, pos);
          return (token = 12);
        }
        if (text2.charCodeAt(pos + 1) === 42) {
          pos += 2;
          const safeLength = len - 1;
          let commentClosed = false;
          while (pos < safeLength) {
            const ch = text2.charCodeAt(pos);
            if (ch === 42 && text2.charCodeAt(pos + 1) === 47) {
              pos += 2;
              commentClosed = true;
              break;
            }
            pos++;
            if (isLineBreak(ch)) {
              if (ch === 13 && text2.charCodeAt(pos) === 10) {
                pos++;
              }
              lineNumber++;
              tokenLineStartOffset = pos;
            }
          }
          if (!commentClosed) {
            pos++;
            scanError = 1;
          }
          value = text2.substring(start, pos);
          return (token = 13);
        }
        value += String.fromCharCode(code);
        pos++;
        return (token = 16);
      // numbers
      case 45:
        value += String.fromCharCode(code);
        pos++;
        if (pos === len || !isDigit(text2.charCodeAt(pos))) {
          return (token = 16);
        }
      // found a minus, followed by a number so
      // we fall through to proceed with scanning
      // numbers
      case 48:
      case 49:
      case 50:
      case 51:
      case 52:
      case 53:
      case 54:
      case 55:
      case 56:
      case 57:
        value += scanNumber();
        return (token = 11);
      // literals and unknown symbols
      default:
        while (pos < len && isUnknownContentCharacter(code)) {
          pos++;
          code = text2.charCodeAt(pos);
        }
        if (tokenOffset !== pos) {
          value = text2.substring(tokenOffset, pos);
          switch (value) {
            case "true":
              return (token = 8);
            case "false":
              return (token = 9);
            case "null":
              return (token = 7);
          }
          return (token = 16);
        }
        value += String.fromCharCode(code);
        pos++;
        return (token = 16);
    }
  }
  function isUnknownContentCharacter(code) {
    if (isWhiteSpace(code) || isLineBreak(code)) {
      return false;
    }
    switch (code) {
      case 125:
      case 93:
      case 123:
      case 91:
      case 34:
      case 58:
      case 44:
      case 47:
        return false;
    }
    return true;
  }
  function scanNextNonTrivia() {
    let result;
    do {
      result = scanNext();
    } while (result >= 12 && result <= 15);
    return result;
  }
  return {
    setPosition,
    getPosition: () => pos,
    scan: ignoreTrivia ? scanNextNonTrivia : scanNext,
    getToken: () => token,
    getTokenValue: () => value,
    getTokenOffset: () => tokenOffset,
    getTokenLength: () => pos - tokenOffset,
    getTokenStartLine: () => lineStartOffset,
    getTokenStartCharacter: () => tokenOffset - prevTokenLineStartOffset,
    getTokenError: () => scanError,
  };
}
function isWhiteSpace(ch) {
  return ch === 32 || ch === 9;
}
function isLineBreak(ch) {
  return ch === 10 || ch === 13;
}
function isDigit(ch) {
  return ch >= 48 && ch <= 57;
}
var CharacterCodes;
(function (CharacterCodes2) {
  CharacterCodes2[(CharacterCodes2["lineFeed"] = 10)] = "lineFeed";
  CharacterCodes2[(CharacterCodes2["carriageReturn"] = 13)] = "carriageReturn";
  CharacterCodes2[(CharacterCodes2["space"] = 32)] = "space";
  CharacterCodes2[(CharacterCodes2["_0"] = 48)] = "_0";
  CharacterCodes2[(CharacterCodes2["_1"] = 49)] = "_1";
  CharacterCodes2[(CharacterCodes2["_2"] = 50)] = "_2";
  CharacterCodes2[(CharacterCodes2["_3"] = 51)] = "_3";
  CharacterCodes2[(CharacterCodes2["_4"] = 52)] = "_4";
  CharacterCodes2[(CharacterCodes2["_5"] = 53)] = "_5";
  CharacterCodes2[(CharacterCodes2["_6"] = 54)] = "_6";
  CharacterCodes2[(CharacterCodes2["_7"] = 55)] = "_7";
  CharacterCodes2[(CharacterCodes2["_8"] = 56)] = "_8";
  CharacterCodes2[(CharacterCodes2["_9"] = 57)] = "_9";
  CharacterCodes2[(CharacterCodes2["a"] = 97)] = "a";
  CharacterCodes2[(CharacterCodes2["b"] = 98)] = "b";
  CharacterCodes2[(CharacterCodes2["c"] = 99)] = "c";
  CharacterCodes2[(CharacterCodes2["d"] = 100)] = "d";
  CharacterCodes2[(CharacterCodes2["e"] = 101)] = "e";
  CharacterCodes2[(CharacterCodes2["f"] = 102)] = "f";
  CharacterCodes2[(CharacterCodes2["g"] = 103)] = "g";
  CharacterCodes2[(CharacterCodes2["h"] = 104)] = "h";
  CharacterCodes2[(CharacterCodes2["i"] = 105)] = "i";
  CharacterCodes2[(CharacterCodes2["j"] = 106)] = "j";
  CharacterCodes2[(CharacterCodes2["k"] = 107)] = "k";
  CharacterCodes2[(CharacterCodes2["l"] = 108)] = "l";
  CharacterCodes2[(CharacterCodes2["m"] = 109)] = "m";
  CharacterCodes2[(CharacterCodes2["n"] = 110)] = "n";
  CharacterCodes2[(CharacterCodes2["o"] = 111)] = "o";
  CharacterCodes2[(CharacterCodes2["p"] = 112)] = "p";
  CharacterCodes2[(CharacterCodes2["q"] = 113)] = "q";
  CharacterCodes2[(CharacterCodes2["r"] = 114)] = "r";
  CharacterCodes2[(CharacterCodes2["s"] = 115)] = "s";
  CharacterCodes2[(CharacterCodes2["t"] = 116)] = "t";
  CharacterCodes2[(CharacterCodes2["u"] = 117)] = "u";
  CharacterCodes2[(CharacterCodes2["v"] = 118)] = "v";
  CharacterCodes2[(CharacterCodes2["w"] = 119)] = "w";
  CharacterCodes2[(CharacterCodes2["x"] = 120)] = "x";
  CharacterCodes2[(CharacterCodes2["y"] = 121)] = "y";
  CharacterCodes2[(CharacterCodes2["z"] = 122)] = "z";
  CharacterCodes2[(CharacterCodes2["A"] = 65)] = "A";
  CharacterCodes2[(CharacterCodes2["B"] = 66)] = "B";
  CharacterCodes2[(CharacterCodes2["C"] = 67)] = "C";
  CharacterCodes2[(CharacterCodes2["D"] = 68)] = "D";
  CharacterCodes2[(CharacterCodes2["E"] = 69)] = "E";
  CharacterCodes2[(CharacterCodes2["F"] = 70)] = "F";
  CharacterCodes2[(CharacterCodes2["G"] = 71)] = "G";
  CharacterCodes2[(CharacterCodes2["H"] = 72)] = "H";
  CharacterCodes2[(CharacterCodes2["I"] = 73)] = "I";
  CharacterCodes2[(CharacterCodes2["J"] = 74)] = "J";
  CharacterCodes2[(CharacterCodes2["K"] = 75)] = "K";
  CharacterCodes2[(CharacterCodes2["L"] = 76)] = "L";
  CharacterCodes2[(CharacterCodes2["M"] = 77)] = "M";
  CharacterCodes2[(CharacterCodes2["N"] = 78)] = "N";
  CharacterCodes2[(CharacterCodes2["O"] = 79)] = "O";
  CharacterCodes2[(CharacterCodes2["P"] = 80)] = "P";
  CharacterCodes2[(CharacterCodes2["Q"] = 81)] = "Q";
  CharacterCodes2[(CharacterCodes2["R"] = 82)] = "R";
  CharacterCodes2[(CharacterCodes2["S"] = 83)] = "S";
  CharacterCodes2[(CharacterCodes2["T"] = 84)] = "T";
  CharacterCodes2[(CharacterCodes2["U"] = 85)] = "U";
  CharacterCodes2[(CharacterCodes2["V"] = 86)] = "V";
  CharacterCodes2[(CharacterCodes2["W"] = 87)] = "W";
  CharacterCodes2[(CharacterCodes2["X"] = 88)] = "X";
  CharacterCodes2[(CharacterCodes2["Y"] = 89)] = "Y";
  CharacterCodes2[(CharacterCodes2["Z"] = 90)] = "Z";
  CharacterCodes2[(CharacterCodes2["asterisk"] = 42)] = "asterisk";
  CharacterCodes2[(CharacterCodes2["backslash"] = 92)] = "backslash";
  CharacterCodes2[(CharacterCodes2["closeBrace"] = 125)] = "closeBrace";
  CharacterCodes2[(CharacterCodes2["closeBracket"] = 93)] = "closeBracket";
  CharacterCodes2[(CharacterCodes2["colon"] = 58)] = "colon";
  CharacterCodes2[(CharacterCodes2["comma"] = 44)] = "comma";
  CharacterCodes2[(CharacterCodes2["dot"] = 46)] = "dot";
  CharacterCodes2[(CharacterCodes2["doubleQuote"] = 34)] = "doubleQuote";
  CharacterCodes2[(CharacterCodes2["minus"] = 45)] = "minus";
  CharacterCodes2[(CharacterCodes2["openBrace"] = 123)] = "openBrace";
  CharacterCodes2[(CharacterCodes2["openBracket"] = 91)] = "openBracket";
  CharacterCodes2[(CharacterCodes2["plus"] = 43)] = "plus";
  CharacterCodes2[(CharacterCodes2["slash"] = 47)] = "slash";
  CharacterCodes2[(CharacterCodes2["formFeed"] = 12)] = "formFeed";
  CharacterCodes2[(CharacterCodes2["tab"] = 9)] = "tab";
})(CharacterCodes || (CharacterCodes = {}));

// node_modules/.pnpm/jsonc-parser@3.3.1/node_modules/jsonc-parser/lib/esm/impl/string-intern.js
var cachedSpaces = new Array(20).fill(0).map((_, index) => {
  return " ".repeat(index);
});
var maxCachedValues = 200;
var cachedBreakLinesWithSpaces = {
  " ": {
    "\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\n" + " ".repeat(index);
    }),
    "\r": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r" + " ".repeat(index);
    }),
    "\r\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r\n" + " ".repeat(index);
    }),
  },
  "	": {
    "\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\n" + "	".repeat(index);
    }),
    "\r": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r" + "	".repeat(index);
    }),
    "\r\n": new Array(maxCachedValues).fill(0).map((_, index) => {
      return "\r\n" + "	".repeat(index);
    }),
  },
};

// node_modules/.pnpm/jsonc-parser@3.3.1/node_modules/jsonc-parser/lib/esm/impl/parser.js
var ParseOptions;
(function (ParseOptions2) {
  ParseOptions2.DEFAULT = {
    allowTrailingComma: false,
  };
})(ParseOptions || (ParseOptions = {}));
function parseTree(text2, errors = [], options = ParseOptions.DEFAULT) {
  let currentParent = {
    type: "array",
    offset: -1,
    length: -1,
    children: [],
    parent: void 0,
  };
  function ensurePropertyComplete(endOffset) {
    if (currentParent.type === "property") {
      currentParent.length = endOffset - currentParent.offset;
      currentParent = currentParent.parent;
    }
  }
  function onValue(valueNode) {
    currentParent.children.push(valueNode);
    return valueNode;
  }
  const visitor = {
    onObjectBegin: (offset) => {
      currentParent = onValue({
        type: "object",
        offset,
        length: -1,
        parent: currentParent,
        children: [],
      });
    },
    onObjectProperty: (name, offset, length) => {
      currentParent = onValue({
        type: "property",
        offset,
        length: -1,
        parent: currentParent,
        children: [],
      });
      currentParent.children.push({
        type: "string",
        value: name,
        offset,
        length,
        parent: currentParent,
      });
    },
    onObjectEnd: (offset, length) => {
      ensurePropertyComplete(offset + length);
      currentParent.length = offset + length - currentParent.offset;
      currentParent = currentParent.parent;
      ensurePropertyComplete(offset + length);
    },
    onArrayBegin: (offset, length) => {
      currentParent = onValue({
        type: "array",
        offset,
        length: -1,
        parent: currentParent,
        children: [],
      });
    },
    onArrayEnd: (offset, length) => {
      currentParent.length = offset + length - currentParent.offset;
      currentParent = currentParent.parent;
      ensurePropertyComplete(offset + length);
    },
    onLiteralValue: (value, offset, length) => {
      onValue({
        type: getNodeType(value),
        offset,
        length,
        parent: currentParent,
        value,
      });
      ensurePropertyComplete(offset + length);
    },
    onSeparator: (sep, offset, length) => {
      if (currentParent.type === "property") {
        if (sep === ":") {
          currentParent.colonOffset = offset;
        } else if (sep === ",") {
          ensurePropertyComplete(offset);
        }
      }
    },
    onError: (error, offset, length) => {
      errors.push({ error, offset, length });
    },
  };
  visit(text2, visitor, options);
  const result = currentParent.children[0];
  if (result) {
    delete result.parent;
  }
  return result;
}
function getNodeValue(node) {
  switch (node.type) {
    case "array":
      return node.children.map(getNodeValue);
    case "object":
      const obj = /* @__PURE__ */ Object.create(null);
      for (let prop of node.children) {
        const valueNode = prop.children[1];
        if (valueNode) {
          obj[prop.children[0].value] = getNodeValue(valueNode);
        }
      }
      return obj;
    case "null":
    case "string":
    case "number":
    case "boolean":
      return node.value;
    default:
      return void 0;
  }
}
function visit(text2, visitor, options = ParseOptions.DEFAULT) {
  const _scanner = createScanner(text2, false);
  const _jsonPath = [];
  let suppressedCallbacks = 0;
  function toNoArgVisit(visitFunction) {
    return visitFunction
      ? () =>
          suppressedCallbacks === 0 &&
          visitFunction(
            _scanner.getTokenOffset(),
            _scanner.getTokenLength(),
            _scanner.getTokenStartLine(),
            _scanner.getTokenStartCharacter(),
          )
      : () => true;
  }
  function toOneArgVisit(visitFunction) {
    return visitFunction
      ? (arg) =>
          suppressedCallbacks === 0 &&
          visitFunction(
            arg,
            _scanner.getTokenOffset(),
            _scanner.getTokenLength(),
            _scanner.getTokenStartLine(),
            _scanner.getTokenStartCharacter(),
          )
      : () => true;
  }
  function toOneArgVisitWithPath(visitFunction) {
    return visitFunction
      ? (arg) =>
          suppressedCallbacks === 0 &&
          visitFunction(
            arg,
            _scanner.getTokenOffset(),
            _scanner.getTokenLength(),
            _scanner.getTokenStartLine(),
            _scanner.getTokenStartCharacter(),
            () => _jsonPath.slice(),
          )
      : () => true;
  }
  function toBeginVisit(visitFunction) {
    return visitFunction
      ? () => {
          if (suppressedCallbacks > 0) {
            suppressedCallbacks++;
          } else {
            let cbReturn = visitFunction(
              _scanner.getTokenOffset(),
              _scanner.getTokenLength(),
              _scanner.getTokenStartLine(),
              _scanner.getTokenStartCharacter(),
              () => _jsonPath.slice(),
            );
            if (cbReturn === false) {
              suppressedCallbacks = 1;
            }
          }
        }
      : () => true;
  }
  function toEndVisit(visitFunction) {
    return visitFunction
      ? () => {
          if (suppressedCallbacks > 0) {
            suppressedCallbacks--;
          }
          if (suppressedCallbacks === 0) {
            visitFunction(
              _scanner.getTokenOffset(),
              _scanner.getTokenLength(),
              _scanner.getTokenStartLine(),
              _scanner.getTokenStartCharacter(),
            );
          }
        }
      : () => true;
  }
  const onObjectBegin = toBeginVisit(visitor.onObjectBegin),
    onObjectProperty = toOneArgVisitWithPath(visitor.onObjectProperty),
    onObjectEnd = toEndVisit(visitor.onObjectEnd),
    onArrayBegin = toBeginVisit(visitor.onArrayBegin),
    onArrayEnd = toEndVisit(visitor.onArrayEnd),
    onLiteralValue = toOneArgVisitWithPath(visitor.onLiteralValue),
    onSeparator = toOneArgVisit(visitor.onSeparator),
    onComment = toNoArgVisit(visitor.onComment),
    onError = toOneArgVisit(visitor.onError);
  const disallowComments = options && options.disallowComments;
  const allowTrailingComma = options && options.allowTrailingComma;
  function scanNext() {
    while (true) {
      const token = _scanner.scan();
      switch (_scanner.getTokenError()) {
        case 4:
          handleError(
            14,
            /* ParseErrorCode.InvalidUnicode */
          );
          break;
        case 5:
          handleError(
            15,
            /* ParseErrorCode.InvalidEscapeCharacter */
          );
          break;
        case 3:
          handleError(
            13,
            /* ParseErrorCode.UnexpectedEndOfNumber */
          );
          break;
        case 1:
          if (!disallowComments) {
            handleError(
              11,
              /* ParseErrorCode.UnexpectedEndOfComment */
            );
          }
          break;
        case 2:
          handleError(
            12,
            /* ParseErrorCode.UnexpectedEndOfString */
          );
          break;
        case 6:
          handleError(
            16,
            /* ParseErrorCode.InvalidCharacter */
          );
          break;
      }
      switch (token) {
        case 12:
        case 13:
          if (disallowComments) {
            handleError(
              10,
              /* ParseErrorCode.InvalidCommentToken */
            );
          } else {
            onComment();
          }
          break;
        case 16:
          handleError(
            1,
            /* ParseErrorCode.InvalidSymbol */
          );
          break;
        case 15:
        case 14:
          break;
        default:
          return token;
      }
    }
  }
  function handleError(error, skipUntilAfter = [], skipUntil = []) {
    onError(error);
    if (skipUntilAfter.length + skipUntil.length > 0) {
      let token = _scanner.getToken();
      while (token !== 17) {
        if (skipUntilAfter.indexOf(token) !== -1) {
          scanNext();
          break;
        } else if (skipUntil.indexOf(token) !== -1) {
          break;
        }
        token = scanNext();
      }
    }
  }
  function parseString(isValue) {
    const value = _scanner.getTokenValue();
    if (isValue) {
      onLiteralValue(value);
    } else {
      onObjectProperty(value);
      _jsonPath.push(value);
    }
    scanNext();
    return true;
  }
  function parseLiteral() {
    switch (_scanner.getToken()) {
      case 11:
        const tokenValue = _scanner.getTokenValue();
        let value = Number(tokenValue);
        if (isNaN(value)) {
          handleError(
            2,
            /* ParseErrorCode.InvalidNumberFormat */
          );
          value = 0;
        }
        onLiteralValue(value);
        break;
      case 7:
        onLiteralValue(null);
        break;
      case 8:
        onLiteralValue(true);
        break;
      case 9:
        onLiteralValue(false);
        break;
      default:
        return false;
    }
    scanNext();
    return true;
  }
  function parseProperty() {
    if (_scanner.getToken() !== 10) {
      handleError(
        3,
        [],
        [
          2, 5,
          /* SyntaxKind.CommaToken */
        ],
      );
      return false;
    }
    parseString(false);
    if (_scanner.getToken() === 6) {
      onSeparator(":");
      scanNext();
      if (!parseValue()) {
        handleError(
          4,
          [],
          [
            2, 5,
            /* SyntaxKind.CommaToken */
          ],
        );
      }
    } else {
      handleError(
        5,
        [],
        [
          2, 5,
          /* SyntaxKind.CommaToken */
        ],
      );
    }
    _jsonPath.pop();
    return true;
  }
  function parseObject() {
    onObjectBegin();
    scanNext();
    let needsComma = false;
    while (_scanner.getToken() !== 2 && _scanner.getToken() !== 17) {
      if (_scanner.getToken() === 5) {
        if (!needsComma) {
          handleError(4, [], []);
        }
        onSeparator(",");
        scanNext();
        if (_scanner.getToken() === 2 && allowTrailingComma) {
          break;
        }
      } else if (needsComma) {
        handleError(6, [], []);
      }
      if (!parseProperty()) {
        handleError(
          4,
          [],
          [
            2, 5,
            /* SyntaxKind.CommaToken */
          ],
        );
      }
      needsComma = true;
    }
    onObjectEnd();
    if (_scanner.getToken() !== 2) {
      handleError(
        7,
        [
          2,
          /* SyntaxKind.CloseBraceToken */
        ],
        [],
      );
    } else {
      scanNext();
    }
    return true;
  }
  function parseArray() {
    onArrayBegin();
    scanNext();
    let isFirstElement = true;
    let needsComma = false;
    while (_scanner.getToken() !== 4 && _scanner.getToken() !== 17) {
      if (_scanner.getToken() === 5) {
        if (!needsComma) {
          handleError(4, [], []);
        }
        onSeparator(",");
        scanNext();
        if (_scanner.getToken() === 4 && allowTrailingComma) {
          break;
        }
      } else if (needsComma) {
        handleError(6, [], []);
      }
      if (isFirstElement) {
        _jsonPath.push(0);
        isFirstElement = false;
      } else {
        _jsonPath[_jsonPath.length - 1]++;
      }
      if (!parseValue()) {
        handleError(
          4,
          [],
          [
            4, 5,
            /* SyntaxKind.CommaToken */
          ],
        );
      }
      needsComma = true;
    }
    onArrayEnd();
    if (!isFirstElement) {
      _jsonPath.pop();
    }
    if (_scanner.getToken() !== 4) {
      handleError(
        8,
        [
          4,
          /* SyntaxKind.CloseBracketToken */
        ],
        [],
      );
    } else {
      scanNext();
    }
    return true;
  }
  function parseValue() {
    switch (_scanner.getToken()) {
      case 3:
        return parseArray();
      case 1:
        return parseObject();
      case 10:
        return parseString(true);
      default:
        return parseLiteral();
    }
  }
  scanNext();
  if (_scanner.getToken() === 17) {
    if (options.allowEmptyContent) {
      return true;
    }
    handleError(4, [], []);
    return false;
  }
  if (!parseValue()) {
    handleError(4, [], []);
    return false;
  }
  if (_scanner.getToken() !== 17) {
    handleError(9, [], []);
  }
  return true;
}
function getNodeType(value) {
  switch (typeof value) {
    case "boolean":
      return "boolean";
    case "number":
      return "number";
    case "string":
      return "string";
    case "object": {
      if (!value) {
        return "null";
      } else if (Array.isArray(value)) {
        return "array";
      }
      return "object";
    }
    default:
      return "null";
  }
}

// node_modules/.pnpm/jsonc-parser@3.3.1/node_modules/jsonc-parser/lib/esm/main.js
var ScanError;
(function (ScanError2) {
  ScanError2[(ScanError2["None"] = 0)] = "None";
  ScanError2[(ScanError2["UnexpectedEndOfComment"] = 1)] =
    "UnexpectedEndOfComment";
  ScanError2[(ScanError2["UnexpectedEndOfString"] = 2)] =
    "UnexpectedEndOfString";
  ScanError2[(ScanError2["UnexpectedEndOfNumber"] = 3)] =
    "UnexpectedEndOfNumber";
  ScanError2[(ScanError2["InvalidUnicode"] = 4)] = "InvalidUnicode";
  ScanError2[(ScanError2["InvalidEscapeCharacter"] = 5)] =
    "InvalidEscapeCharacter";
  ScanError2[(ScanError2["InvalidCharacter"] = 6)] = "InvalidCharacter";
})(ScanError || (ScanError = {}));
var SyntaxKind;
(function (SyntaxKind2) {
  SyntaxKind2[(SyntaxKind2["OpenBraceToken"] = 1)] = "OpenBraceToken";
  SyntaxKind2[(SyntaxKind2["CloseBraceToken"] = 2)] = "CloseBraceToken";
  SyntaxKind2[(SyntaxKind2["OpenBracketToken"] = 3)] = "OpenBracketToken";
  SyntaxKind2[(SyntaxKind2["CloseBracketToken"] = 4)] = "CloseBracketToken";
  SyntaxKind2[(SyntaxKind2["CommaToken"] = 5)] = "CommaToken";
  SyntaxKind2[(SyntaxKind2["ColonToken"] = 6)] = "ColonToken";
  SyntaxKind2[(SyntaxKind2["NullKeyword"] = 7)] = "NullKeyword";
  SyntaxKind2[(SyntaxKind2["TrueKeyword"] = 8)] = "TrueKeyword";
  SyntaxKind2[(SyntaxKind2["FalseKeyword"] = 9)] = "FalseKeyword";
  SyntaxKind2[(SyntaxKind2["StringLiteral"] = 10)] = "StringLiteral";
  SyntaxKind2[(SyntaxKind2["NumericLiteral"] = 11)] = "NumericLiteral";
  SyntaxKind2[(SyntaxKind2["LineCommentTrivia"] = 12)] = "LineCommentTrivia";
  SyntaxKind2[(SyntaxKind2["BlockCommentTrivia"] = 13)] = "BlockCommentTrivia";
  SyntaxKind2[(SyntaxKind2["LineBreakTrivia"] = 14)] = "LineBreakTrivia";
  SyntaxKind2[(SyntaxKind2["Trivia"] = 15)] = "Trivia";
  SyntaxKind2[(SyntaxKind2["Unknown"] = 16)] = "Unknown";
  SyntaxKind2[(SyntaxKind2["EOF"] = 17)] = "EOF";
})(SyntaxKind || (SyntaxKind = {}));
var parseTree2 = parseTree;
var getNodeValue2 = getNodeValue;
var ParseErrorCode;
(function (ParseErrorCode2) {
  ParseErrorCode2[(ParseErrorCode2["InvalidSymbol"] = 1)] = "InvalidSymbol";
  ParseErrorCode2[(ParseErrorCode2["InvalidNumberFormat"] = 2)] =
    "InvalidNumberFormat";
  ParseErrorCode2[(ParseErrorCode2["PropertyNameExpected"] = 3)] =
    "PropertyNameExpected";
  ParseErrorCode2[(ParseErrorCode2["ValueExpected"] = 4)] = "ValueExpected";
  ParseErrorCode2[(ParseErrorCode2["ColonExpected"] = 5)] = "ColonExpected";
  ParseErrorCode2[(ParseErrorCode2["CommaExpected"] = 6)] = "CommaExpected";
  ParseErrorCode2[(ParseErrorCode2["CloseBraceExpected"] = 7)] =
    "CloseBraceExpected";
  ParseErrorCode2[(ParseErrorCode2["CloseBracketExpected"] = 8)] =
    "CloseBracketExpected";
  ParseErrorCode2[(ParseErrorCode2["EndOfFileExpected"] = 9)] =
    "EndOfFileExpected";
  ParseErrorCode2[(ParseErrorCode2["InvalidCommentToken"] = 10)] =
    "InvalidCommentToken";
  ParseErrorCode2[(ParseErrorCode2["UnexpectedEndOfComment"] = 11)] =
    "UnexpectedEndOfComment";
  ParseErrorCode2[(ParseErrorCode2["UnexpectedEndOfString"] = 12)] =
    "UnexpectedEndOfString";
  ParseErrorCode2[(ParseErrorCode2["UnexpectedEndOfNumber"] = 13)] =
    "UnexpectedEndOfNumber";
  ParseErrorCode2[(ParseErrorCode2["InvalidUnicode"] = 14)] = "InvalidUnicode";
  ParseErrorCode2[(ParseErrorCode2["InvalidEscapeCharacter"] = 15)] =
    "InvalidEscapeCharacter";
  ParseErrorCode2[(ParseErrorCode2["InvalidCharacter"] = 16)] =
    "InvalidCharacter";
})(ParseErrorCode || (ParseErrorCode = {}));

// scripts/validator-dist.mjs
var maxFileBytes = 95 * 1024 * 1024;
var checksumFile = "SHA256SUMS";
var innerChecksumFile = "BINARIES-SHA256SUMS";
var segment = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
var environmentName = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
function check(condition, message) {
  if (!condition) throw new Error(`Distribution ${message}`);
}
function object(value, keys, label) {
  check(
    value && typeof value === "object" && !Array.isArray(value),
    `${label} must be an object`,
  );
  check(
    Object.keys(value).every((key) => keys.includes(key)),
    `${label} has unknown fields`,
  );
}
function text(value, pattern, label) {
  check(
    typeof value === "string" && pattern.test(value),
    `${label} is invalid`,
  );
}
function validateDistPolicy(policy) {
  object(
    policy,
    [
      "schemaVersion",
      "repository",
      "baseUrl",
      "adminId",
      "adminTokenSecret",
      "githubEnvironment",
      "tagPattern",
      "artifactPattern",
      "files",
    ],
    "policy",
  );
  check(policy.schemaVersion === 1, "schemaVersion must be 1");
  text(policy.repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "repository");
  text(
    policy.baseUrl,
    /^https:\/\/[a-z0-9.-]+$/,
    "baseUrl (a bare https origin)",
  );
  text(policy.adminId, /^[a-z0-9][a-z0-9-]{0,62}$/, "adminId");
  text(policy.adminTokenSecret, /^[A-Z][A-Z0-9_]*$/, "adminTokenSecret");
  check(
    !/^(?:GITHUB_TOKEN|ACTIONS_|GITHUB_)/.test(policy.adminTokenSecret),
    "adminTokenSecret must name a dedicated secret",
  );
  text(policy.githubEnvironment, environmentName, "githubEnvironment");
  check(
    policy.githubEnvironment !== "preview" &&
      !policy.githubEnvironment.startsWith("preview-"),
    "githubEnvironment must not be a preview environment",
  );
  check(typeof policy.tagPattern === "string", "tagPattern must be a string");
  try {
    new RegExp(policy.tagPattern);
  } catch {
    check(false, "tagPattern must be a regular expression");
  }
  check(
    policy.tagPattern.startsWith("^") && policy.tagPattern.endsWith("$"),
    "tagPattern must be anchored with ^ and $",
  );
  text(policy.artifactPattern, /^[A-Za-z0-9_.*-]+$/, "artifactPattern");
  check(
    Array.isArray(policy.files) &&
      policy.files.length > 0 &&
      policy.files.length <= 16,
    "files must list 1 to 16 entries",
  );
  const names = /* @__PURE__ */ new Set();
  for (const file of policy.files) {
    object(file, ["source", "name", "archive", "member"], "file");
    text(file.source, segment, "file source");
    text(file.name, /^[A-Za-z0-9{][A-Za-z0-9._+{}-]{0,127}$/, "file name");
    check(
      file.name.replaceAll("{tag}", "").match(/[{}]/) === null,
      "file name may only use the {tag} placeholder",
    );
    check(
      ["tar.gz", "none"].includes(file.archive),
      "file archive must be tar.gz or none",
    );
    if (file.archive === "tar.gz") {
      text(file.member, segment, "file member");
      check(
        file.name.endsWith(".tar.gz"),
        "an archived file name must end in .tar.gz",
      );
    } else {
      check(file.member === void 0, "member is only for archived files");
    }
    check(!names.has(file.name), "file names must be unique");
    names.add(file.name);
    check(
      ![checksumFile, innerChecksumFile].includes(file.name),
      "file name collides with a generated checksum file",
    );
  }
  return policy;
}
function loadDistPolicy(root, policyPath = ".github/dist-policy.jsonc") {
  check(
    typeof policyPath === "string" &&
      /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/.test(policyPath) &&
      !policyPath.split("/").includes(".."),
    "policy path must be repository-relative",
  );
  const resolved = path.resolve(root, policyPath);
  check(
    resolved.startsWith(path.resolve(root) + path.sep),
    "policy path escapes the repository",
  );
  const source = fs.readFileSync(resolved, "utf8");
  const errors = [];
  const tree = parseTree2(source, errors, { allowTrailingComma: true });
  check(tree && errors.length === 0, "policy is not valid JSONC");
  return validateDistPolicy(getNodeValue2(tree));
}
function assertPublishContext(policy, { repository, refType, refName }) {
  check(
    repository === policy.repository,
    `publishes only from ${policy.repository}`,
  );
  check(
    refType === "tag",
    "publishes only from a release tag, not a branch or pull request",
  );
  check(
    new RegExp(policy.tagPattern).test(refName ?? ""),
    "tag does not match the policy tagPattern",
  );
}
function expandName(template, tag) {
  return template.replaceAll("{tag}", tag);
}
function planFor(policy) {
  return {
    githubEnvironment: policy.githubEnvironment,
    artifactPattern: policy.artifactPattern,
    adminTokenSecret: policy.adminTokenSecret,
  };
}
function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(1 << 20);
    for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;)
      hash.update(buffer.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}
function find(root, name) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.name === name) found.push(full);
    }
  };
  walk(root);
  return found;
}
function stage(policy, { tag, artifactDir, outDir }) {
  const names = /* @__PURE__ */ new Set();
  const files = policy.files.map((file) => {
    const name = expandName(file.name, tag);
    check(segment.test(name), `file name ${name} is invalid`);
    check(!names.has(name), "file names must be unique");
    names.add(name);
    check(
      ![checksumFile, innerChecksumFile].includes(name),
      "file name collides with a generated checksum file",
    );
    return { file, name };
  });
  fs.mkdirSync(outDir, { recursive: true });
  const staged = [];
  const inner = [];
  for (const { file, name } of files) {
    const matches = find(artifactDir, file.source);
    check(
      matches.length === 1,
      `expected exactly one ${file.source} in the build artifacts, found ${matches.length}`,
    );
    const target = path.join(outDir, name);
    if (file.archive === "tar.gz") {
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "dist-member-"));
      try {
        fs.copyFileSync(matches[0], path.join(work, file.member));
        fs.chmodSync(path.join(work, file.member), 493);
        const tar = spawnSync(
          "bash",
          [
            "-ec",
            'tar --sort=name --owner=0 --group=0 --numeric-owner --mtime=@0 -cf - -C "$1" "$2" | gzip -n -9 > "$3"',
            "stage",
            work,
            file.member,
            target,
          ],
          { encoding: "utf8" },
        );
        check(tar.status === 0, "could not create the archive");
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
      inner.push(`${sha256File(matches[0])}  ${file.member}  (${name})`);
    } else {
      fs.copyFileSync(matches[0], target);
    }
    const size = fs.statSync(target).size;
    check(
      size > 0 && size <= maxFileBytes,
      `${name} must be between 1 byte and ${maxFileBytes} bytes (is ${size})`,
    );
    staged.push({ name, file: target, size, sha256: sha256File(target) });
  }
  const write = (name, body) => {
    const target = path.join(outDir, name);
    fs.writeFileSync(target, body);
    return {
      name,
      file: target,
      size: Buffer.byteLength(body),
      sha256: sha256File(target),
    };
  };
  const sums = write(
    checksumFile,
    staged.map((f) => `${f.sha256}  ${f.name}`).join("\n") + "\n",
  );
  const binaries = inner.length
    ? write(innerChecksumFile, inner.join("\n") + "\n")
    : null;
  return [...staged, sums, ...(binaries ? [binaries] : [])];
}
function basic(id, token) {
  return "Basic " + Buffer.from(`${id}:${token}`).toString("base64");
}
async function publish(policy, tag, files, { token, fetchImpl = fetch }) {
  check(
    typeof token === "string" && token.length >= 32,
    "admin token is missing",
  );
  const headers = { authorization: basic(policy.adminId, token) };
  const url = (name) => `${policy.baseUrl}/${tag}/${name}`;
  const results = [];
  for (const f of files) {
    const body = fs.readFileSync(f.file);
    let res = await fetchImpl(url(f.name), {
      method: "PUT",
      headers: { ...headers, "content-type": "application/octet-stream" },
      body,
    });
    if (res.status === 409) {
      const existing = await fetchImpl(url(f.name), { headers });
      check(
        existing.status === 200,
        `${f.name} exists but cannot be read back (${existing.status})`,
      );
      const got = crypto
        .createHash("sha256")
        .update(Buffer.from(await existing.arrayBuffer()))
        .digest("hex");
      check(
        got === f.sha256,
        `${f.name} already exists with different content; releases are immutable`,
      );
      results.push({ name: f.name, status: "unchanged" });
      continue;
    }
    check(res.status === 201, `upload of ${f.name} failed with ${res.status}`);
    results.push({ name: f.name, status: "uploaded" });
  }
  for (const f of files) {
    const res = await fetchImpl(url(f.name), { method: "HEAD", headers });
    check(
      res.status === 200,
      `${f.name} is not readable after upload (${res.status})`,
    );
    check(
      Number(res.headers.get("content-length")) === f.size,
      `${f.name} has the wrong size after upload`,
    );
  }
  const sums = files.find((f) => f.name === checksumFile);
  const back = await fetchImpl(url(checksumFile), { headers });
  check(back.status === 200, `${checksumFile} is not readable after upload`);
  const downloaded = crypto
    .createHash("sha256")
    .update(Buffer.from(await back.arrayBuffer()))
    .digest("hex");
  check(downloaded === sums.sha256, `${checksumFile} differs after upload`);
  return { results, checksumsSha256: sums.sha256 };
}

// scripts/validator-dist-cli.mjs
try {
  const command = process.argv[2];
  if (process.argv.length !== 3 || !["plan", "publish"].includes(command))
    throw new Error("Distribution command must be plan or publish");
  const policy = loadDistPolicy(
    process.cwd(),
    process.env.DIST_POLICY_PATH || void 0,
  );
  assertPublishContext(policy, {
    repository: process.env.SOURCE_REPOSITORY,
    refType: process.env.SOURCE_REF_TYPE,
    refName: process.env.SOURCE_REF_NAME,
  });
  if (command === "plan") {
    if (!process.env.GITHUB_OUTPUT)
      throw new Error("Distribution GITHUB_OUTPUT is required");
    fs2.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `plan=${JSON.stringify(planFor(policy))}
`,
    );
  } else {
    const tag = process.env.SOURCE_REF_NAME;
    const artifactDir = process.env.ARTIFACT_DIR;
    if (!artifactDir) throw new Error("Distribution ARTIFACT_DIR is required");
    const outDir = fs2.mkdtempSync(path2.join(os2.tmpdir(), "validator-dist-"));
    const files = stage(policy, { tag, artifactDir, outDir });
    const { results, checksumsSha256 } = await publish(policy, tag, files, {
      token: process.env.DIST_ADMIN_TOKEN,
    });
    const lines = [
      `### Published ${tag} to ${policy.baseUrl}`,
      "",
      ...files.map(
        (f) =>
          `- \`${f.name}\` ${f.size} bytes sha256 \`${f.sha256}\` (${results.find((r) => r.name === f.name).status})`,
      ),
      "",
      `Announce this SHA-256 of \`SHA256SUMS\` out of band: \`${checksumsSha256}\``,
    ];
    process.stdout.write(lines.join("\n") + "\n");
    if (process.env.GITHUB_STEP_SUMMARY)
      fs2.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        lines.join("\n") + "\n",
      );
  }
} catch (error) {
  process.stderr.write(`${error.message}
`);
  process.exitCode = 1;
}
