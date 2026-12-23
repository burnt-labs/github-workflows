/* eslint-disable */

// scripts/terraform-cli.mjs
import fs2 from "node:fs";
import process from "node:process";

// scripts/terraform.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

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

// scripts/terraform.mjs
var defaultPolicyPath = ".github/terraform-policy.jsonc";
var commitPattern = /^[0-9a-f]{40}$/;
var roleArn = /^arn:aws:iam::[0-9]{12}:role\/[A-Za-z0-9+=,.@_/-]+$/;
var fingerprintPattern = /^[0-9a-f]{64}$/;
var loginPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
var addressPattern = /^[A-Za-z0-9_.[\]"/-]{1,256}$/;
function check(condition, message) {
  if (!condition) throw new Error(`Terraform ${message}`);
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
function relative(value, label) {
  text(value, /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/, label);
  check(
    !value.split("/").includes(".."),
    `${label} must be repository-relative`,
  );
}
function validateApprovers(approvers, label) {
  check(
    Array.isArray(approvers) && approvers.length > 0,
    `${label} approvers must name at least one GitHub login`,
  );
  for (const login of approvers) text(login, loginPattern, `${label} approver`);
}
function validateApply(apply, planRoleArn, label) {
  object(apply, ["awsRoleArn", "githubEnvironment", "approvers"], label);
  text(apply.awsRoleArn, roleArn, `${label} awsRoleArn`);
  check(
    apply.awsRoleArn !== planRoleArn,
    `${label} awsRoleArn must differ from the plan role`,
  );
  text(
    apply.githubEnvironment,
    /^(?!preview(?:-|$))[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/,
    `${label} githubEnvironment`,
  );
  validateApprovers(apply.approvers, label);
}
function validateTerraformPolicy(policy) {
  object(policy, ["schemaVersion", "stacks"], "policy");
  check(policy.schemaVersion === 1, "schemaVersion must be 1");
  check(
    policy.stacks &&
      typeof policy.stacks === "object" &&
      !Array.isArray(policy.stacks) &&
      Object.keys(policy.stacks).length > 0,
    "stacks must name at least one stack",
  );
  for (const [name, stack] of Object.entries(policy.stacks)) {
    text(name, /^[a-z0-9][a-z0-9-]{0,62}$/, "stack name");
    object(
      stack,
      [
        "workingDirectory",
        "awsRegion",
        "awsPlanRoleArn",
        "awsProfile",
        "resources",
        "apply",
      ],
      `stack ${name}`,
    );
    relative(stack.workingDirectory, `stack ${name} workingDirectory`);
    text(
      stack.awsRegion,
      /^[a-z]{2}(?:-[a-z]+)+-[0-9]$/,
      `stack ${name} awsRegion`,
    );
    text(stack.awsPlanRoleArn, roleArn, `stack ${name} awsPlanRoleArn`);
    if (stack.awsProfile !== void 0)
      text(
        stack.awsProfile,
        /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/,
        `stack ${name} awsProfile`,
      );
    check(
      Array.isArray(stack.resources) && stack.resources.length > 0,
      `stack ${name} resources must list at least one address`,
    );
    for (const address of stack.resources)
      text(address, addressPattern, `stack ${name} resource address`);
    validateApply(stack.apply, stack.awsPlanRoleArn, `stack ${name} apply`);
  }
  return policy;
}
function parsePolicy(source) {
  const errors = [];
  const tree = parseTree2(source, errors, { allowTrailingComma: true });
  check(tree && errors.length === 0, "policy is not valid JSONC");
  return getNodeValue2(tree);
}
function loadTerraformPolicy(root, policyPath = defaultPolicyPath) {
  relative(policyPath, "policy path");
  return validateTerraformPolicy(
    parsePolicy(fs.readFileSync(path.join(root, policyPath), "utf8")),
  );
}
function approversOf(source, name) {
  const stacks = parsePolicy(source)?.stacks;
  check(
    stacks && typeof name === "string" && Object.hasOwn(stacks, name),
    "stack is not in the default branch's policy",
  );
  const approvers = stacks[name]?.apply?.approvers;
  validateApprovers(approvers, `stack ${name}`);
  return approvers;
}
function assertPlanContext({ event, repository, headRepository }) {
  check(event === "pull_request", "plan runs only on pull_request");
  check(
    repository && headRepository === repository,
    "plan runs only for branches of the same repository",
  );
}
function assertApplyContext(
  approvers,
  { event, ref, defaultBranch, actors, reviewed },
) {
  check(event === "workflow_dispatch", "apply runs only on workflow_dispatch");
  check(
    defaultBranch && ref === `refs/heads/${defaultBranch}`,
    "apply runs only from the default branch",
  );
  for (const actor of actors)
    check(
      approvers.includes(actor),
      `apply was started by ${actor || "nobody"}, who is not an approver`,
    );
  check(
    fingerprintPattern.test(reviewed ?? ""),
    "apply needs the fingerprint of the reviewed plan",
  );
}
function assertApproved(reviews, { approvers, author, head }) {
  const latest = /* @__PURE__ */ new Map();
  for (const { user, state, commit_id: commit } of reviews)
    if (
      user?.type === "User" &&
      user.login !== author &&
      approvers.includes(user.login) &&
      state !== "COMMENTED" &&
      state !== "PENDING"
    )
      latest.set(user.login, { state, commit });
  const verdicts = [...latest.values()];
  check(
    verdicts.every(({ state }) => state !== "CHANGES_REQUESTED"),
    "review: an approver requested changes",
  );
  check(
    verdicts.some(
      ({ state, commit }) => state === "APPROVED" && commit === head,
    ),
    `review: waiting for ${approvers.join(" or ")} to approve commit ${head}. After the approval, re-run this job`,
  );
}
async function assertHumanReview(context, get) {
  const { operation, stack, policyPath, repository, defaultBranch, commit } =
    context;
  check(repository && defaultBranch, "review needs the repository");
  check(commitPattern.test(commit ?? ""), "review needs a full commit SHA");
  relative(policyPath, "policy path");
  const approvers = approversOf(
    await get(
      `contents/${policyPath}?ref=${encodeURIComponent(defaultBranch)}`,
      "raw",
    ),
    stack,
  );
  let pull;
  if (operation === "plan") {
    assertPlanContext(context);
    check(/^[1-9][0-9]*$/.test(context.number ?? ""), "plan has no number");
    pull = await get(`pulls/${context.number}`);
    check(pull.state === "open", "review: the pull request is not open");
    check(
      pull.head?.repo?.full_name === repository,
      "plan runs only for branches of the same repository",
    );
    check(
      pull.head.sha === commit,
      "review: the pull request has a newer commit than this run",
    );
  } else {
    assertApplyContext(approvers, context);
    const tip = await get(`git/ref/heads/${encodeURIComponent(defaultBranch)}`);
    check(
      tip.object?.sha === commit,
      "review: the default branch has moved since this run started",
    );
    const merged = (await get(`commits/${commit}/pulls`)).filter(
      (item) => item.merged_at && item.merge_commit_sha === commit,
    );
    check(
      merged.length === 1,
      "review: the newest commit is not the merge of one pull request",
    );
    pull = merged[0];
    const [result, approved] = await Promise.all(
      [commit, pull.head.sha].map((sha) => get(`git/commits/${sha}`)),
    );
    check(
      result.tree?.sha && result.tree.sha === approved.tree?.sha,
      "review: the merged files differ from the approved revision. Update the pull request before it merges",
    );
  }
  check(
    pull.base?.ref === defaultBranch,
    "review: the pull request does not target the default branch",
  );
  const reviews = [];
  for (let page = 1; ; page += 1) {
    const batch = await get(
      `pulls/${pull.number}/reviews?per_page=100&page=${page}`,
    );
    reviews.push(...batch);
    if (batch.length < 100) break;
  }
  assertApproved(reviews, {
    approvers,
    author: pull.user?.login,
    head: pull.head.sha,
  });
}
function version(root, file) {
  const value = fs.readFileSync(path.join(root, file), "utf8").trim();
  text(value, /^[0-9]+\.[0-9]+\.[0-9]+$/, file);
  return value;
}
function planFor(root, policy, name, operation = "plan") {
  check(
    typeof name === "string" && Object.hasOwn(policy.stacks, name),
    "stack is not in the policy",
  );
  const stack = policy.stacks[name];
  check(
    fs.existsSync(path.join(root, stack.workingDirectory, "terragrunt.hcl")),
    `stack ${name} has no terragrunt.hcl in its workingDirectory`,
  );
  return {
    "working-directory": stack.workingDirectory,
    "aws-region": stack.awsRegion,
    "aws-role-arn":
      operation === "apply" ? stack.apply.awsRoleArn : stack.awsPlanRoleArn,
    "github-environment":
      operation === "apply" ? stack.apply.githubEnvironment : "",
    "aws-profile": stack.awsProfile ?? "",
    "terraform-version": version(root, ".terraform-version"),
    "terragrunt-version": version(root, ".terragrunt-version"),
  };
}
function countChanges(plan) {
  check(
    /^1\./.test(plan?.format_version ?? "") && plan.errored !== true,
    "plan is incomplete or has an unknown format",
  );
  const counts = { import: 0, add: 0, change: 0, destroy: 0 };
  for (const { change } of plan.resource_changes ?? []) {
    if (change.importing) counts.import += 1;
    const actions = change.actions.join("/");
    if (actions === "create") counts.add += 1;
    else if (actions === "update") counts.change += 1;
    else if (!["no-op", "read", "forget"].includes(actions))
      counts.destroy += 1;
  }
  return counts;
}
var sorted = (value) => {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted(value[key])]),
    );
  return value;
};
function fingerprint(plan) {
  const {
    resource_changes = [],
    output_changes = {},
    variables = {},
    configuration,
  } = plan;
  const changes = resource_changes.toSorted((a, b) =>
    `${a.address} ${a.deposed ?? ""}` < `${b.address} ${b.deposed ?? ""}`
      ? -1
      : 1,
  );
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify(
        sorted({ changes, output_changes, variables, configuration }),
      ),
    )
    .digest("hex");
}
function assertReviewed(plan, reviewed) {
  check(
    fingerprintPattern.test(reviewed ?? "") && fingerprint(plan) === reviewed,
    "plan is not the reviewed plan: review the new plan and start again",
  );
}
function assertDeclared(plan, resources) {
  const other = (plan.resource_changes ?? []).filter(
    ({ address, deposed }) => deposed || !resources.includes(address),
  );
  check(
    other.length === 0,
    `plan covers ${other.length} resource(s) that the policy does not list`,
  );
}
var actionNames = {
  "no-op": "no change",
  create: "create",
  update: "change",
  read: "read",
  forget: "remove from state",
};
var plain = (value) =>
  value === null || ["boolean", "number"].includes(typeof value);
var hasUnknown = (value) =>
  value === true ||
  (value !== null &&
    typeof value === "object" &&
    Object.values(value).some(hasUnknown));
function changedAttributes(change) {
  const { before, after, after_unknown: unknown } = change;
  const keys = new Set(
    [before, after, unknown].flatMap((value) => Object.keys(value ?? {})),
  );
  return [...keys].sort().flatMap((key) => {
    const was = before?.[key] ?? null;
    const will = after?.[key] ?? null;
    const pending = hasUnknown(unknown?.[key]);
    if (
      !pending &&
      JSON.stringify(sorted(was)) === JSON.stringify(sorted(will))
    )
      return [];
    const known = /^[a-z][a-z0-9_]{0,63}$/.test(key);
    const name = known ? key : "other";
    const hidden =
      !known ||
      pending ||
      change.before_sensitive === true ||
      change.after_sensitive === true ||
      change.before_sensitive?.[key] ||
      change.after_sensitive?.[key] ||
      !plain(was) ||
      !plain(will);
    return [hidden ? `\`${name}\`` : `\`${name}\` (${was} to ${will})`];
  });
}
function renderSummary(name, source, plan, resources) {
  const counts = countChanges(plan);
  const outputs = Object.values(plan.output_changes ?? {}).filter(
    ({ actions }) => actions?.join() !== "no-op",
  ).length;
  const lines = resources.map((address) => {
    const found = (plan.resource_changes ?? []).find(
      (item) => item.address === address,
    );
    if (!found) return `| \`${address}\` | not in the plan | |`;
    const actions = found.change.actions.join("/");
    const action = Object.hasOwn(actionNames, actions)
      ? actionNames[actions]
      : "destroy or replace";
    return `| \`${address}\` | ${action} | ${changedAttributes(found.change).join(", ")} |`;
  });
  return [
    `### Terraform plan: ${name}`,
    "",
    `${counts.import} to import, ${counts.add} to add, ${counts.change} to change, ${counts.destroy} to destroy or replace, ${outputs} output(s) to change. Planned from \`${source.commit}\`.`,
    "",
    `Plan fingerprint: \`${source.fingerprint}\``,
    "",
    "| Resource | Action | Changed attributes |",
    "| --- | --- | --- |",
    ...lines,
    "",
    "Only booleans, numbers and nulls are shown. Read the other values in the approved commit.",
    "",
  ].join("\n");
}
function errorHeadings(log) {
  const headings = log
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split("\n")
    .flatMap((line) => line.match(/\bError: .*/)?.[0] ?? [])
    .map((line) => line.replace(/[^ -~]/g, "").slice(0, 300));
  return [...new Set(headings)].slice(0, 10);
}

// scripts/terraform-cli.mjs
var required = (name) => {
  if (!process.env[name]) throw new Error(`Terraform ${name} is required`);
  return process.env[name];
};
async function github(resource, format2) {
  const response = await fetch(
    `${required("GITHUB_API_URL")}/repos/${required("SOURCE_REPOSITORY")}/${resource}`,
    {
      headers: {
        accept: `application/vnd.github${format2 ? `.${format2}` : ""}+json`,
        authorization: `Bearer ${required("GITHUB_TOKEN")}`,
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(3e4),
    },
  );
  if (!response.ok)
    throw new Error(
      `Terraform review: GitHub answered ${response.status} for ${resource}`,
    );
  return format2 ? response.text() : response.json();
}
try {
  const command = process.argv[2];
  if (
    process.argv.length !== 3 ||
    !["approval", "policy", "review", "failure"].includes(command)
  )
    throw new Error(
      "Terraform command must be approval, policy, review or failure",
    );
  const stack = required("TERRAFORM_STACK");
  const operation = required("TERRAFORM_OPERATION");
  if (!["plan", "apply"].includes(operation))
    throw new Error("Terraform operation must be plan or apply");
  const root = process.cwd();
  const policyPath = process.env.TERRAFORM_POLICY_PATH || void 0;
  if (command === "approval") {
    await assertHumanReview(
      {
        operation,
        stack,
        policyPath: required("TERRAFORM_POLICY_PATH"),
        event: process.env.SOURCE_EVENT,
        ref: process.env.SOURCE_REF,
        repository: process.env.SOURCE_REPOSITORY,
        headRepository: process.env.SOURCE_HEAD_REPOSITORY,
        defaultBranch: process.env.DEFAULT_BRANCH,
        number: process.env.SOURCE_PULL_REQUEST,
        commit: process.env.SOURCE_COMMIT,
        actors: [process.env.SOURCE_ACTOR, process.env.SOURCE_TRIGGERING_ACTOR],
        reviewed: process.env.REVIEWED_PLAN,
      },
      github,
    );
  } else if (command === "policy") {
    const policy = loadTerraformPolicy(root, policyPath);
    fs2.appendFileSync(
      required("GITHUB_OUTPUT"),
      Object.entries(planFor(root, policy, stack, operation))
        .map(
          ([key, value]) => `${key}=${value}
`,
        )
        .join(""),
    );
  } else if (command === "review") {
    const plan = JSON.parse(fs2.readFileSync(required("PLAN_JSON"), "utf8"));
    const policy = loadTerraformPolicy(root, policyPath);
    planFor(root, policy, stack, operation);
    const { resources } = policy.stacks[stack];
    assertDeclared(plan, resources);
    const { destroy } = countChanges(plan);
    fs2.appendFileSync(
      required("GITHUB_STEP_SUMMARY"),
      renderSummary(
        stack,
        {
          commit: required("SOURCE_COMMIT"),
          fingerprint: fingerprint(plan),
        },
        plan,
        resources,
      ),
    );
    if (destroy > 0)
      throw new Error(
        `Terraform plan destroys or replaces ${destroy} resource(s)`,
      );
    if (operation === "apply") assertReviewed(plan, process.env.REVIEWED_PLAN);
  } else {
    const log = fs2.readFileSync(required("TERRAFORM_LOG"), "utf8");
    throw new Error(["Terraform failed", ...errorHeadings(log)].join("\n  "));
  }
} catch (error) {
  process.stderr.write(`${error.message}
`);
  process.exitCode = 1;
}
