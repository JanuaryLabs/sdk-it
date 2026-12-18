type Init = Omit<RequestInit, 'headers'> & { headers: Headers };
export type RequestConfig = { init: Init; url: URL };
/** The methods an OpenAPI operation uses, as an HTTP request line writes them. */
export type Method =
  'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'TRACE' | 'HEAD';
export type HeadersInit = [string, string][] | Record<string, string>;

export type BodyInit =
  ArrayBuffer | Blob | FormData | URLSearchParams | null | string;

function template(
  templateString: string,
  templateVariables: Record<string, any>,
): string {
  const nargs = /{([0-9a-zA-Z_]+)}/g;
  return templateString.replace(nargs, (match, key: string, index: number) => {
    // Handle escaped double braces
    if (
      templateString[index - 1] === '{' &&
      templateString[index + match.length] === '}'
    ) {
      return key;
    }

    const result = key in templateVariables ? templateVariables[key] : null;
    return result === null || result === undefined
      ? ''
      : encodeURIComponent(String(result));
  });
}

type Input = Record<string, any>;

// Validated inputs can carry Date (coerce-date) values; String(new Date())
// yields a local-time RFC 2822 string, so serialize Dates as ISO 8601.
function toWireValue(value: any): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** The values a field sends: none when the caller left it out, one per item of an array. */
function wireItems(value: any): any[] {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

type Props = {
  /** The media type the body is sent as. */
  contentType: string;
  inputHeaders: string[];
  inputQuery: string[];
  inputBody: string[];
  inputParams: string[];
};

abstract class Serializer {
  protected input: Input;
  protected props: Props;

  constructor(input: Input, props: Props) {
    this.input = input;
    this.props = props;
  }

  abstract getBody(): BodyInit | null;
  abstract getHeaders(): Record<string, string>;
  serialize(path: string, baseUrl: string): Serialized {
    const params = this.props.inputParams.reduce<Record<string, any>>(
      (acc, key) => {
        acc[key] = this.input[key];
        return acc;
      },
      {},
    );
    const url = new URL(`${baseUrl}${template(path, params)}`);

    const headers: Record<string, string> = { ...this.getHeaders() };
    for (const header of this.props.inputHeaders) {
      const value = this.input[header];
      if (value !== undefined) {
        headers[header] = toWireValue(value);
      }
    }

    for (const key of this.props.inputQuery) {
      for (const item of wireItems(this.input[key])) {
        url.searchParams.append(key, toWireValue(item));
      }
    }

    return {
      body: this.getBody(),
      url,
      headers,
    };
  }
}

interface Serialized {
  body: BodyInit | null;
  headers: Record<string, string>;
  url: URL;
}

class JsonSerializer extends Serializer {
  getBody(): BodyInit | null {
    const body: Record<string, any> = {};
    if (
      this.props.inputBody.length === 1 &&
      this.props.inputBody[0] === '$body'
    ) {
      return JSON.stringify(this.input.$body);
    }

    for (const prop of this.props.inputBody) {
      body[prop] = this.input[prop];
    }
    return JSON.stringify(body);
  }
  getHeaders(): Record<string, string> {
    return {
      'Content-Type': this.props.contentType,
      Accept: 'application/json',
    };
  }
}

class UrlencodedSerializer extends Serializer {
  getBody(): BodyInit | null {
    const body = new URLSearchParams();
    for (const prop of this.props.inputBody) {
      for (const item of wireItems(this.input[prop])) {
        body.append(prop, toWireValue(item));
      }
    }
    return body;
  }
  getHeaders(): Record<string, string> {
    return {
      'Content-Type': this.props.contentType,
      Accept: 'application/json',
    };
  }
}

class EmptySerializer extends Serializer {
  getBody(): BodyInit | null {
    return null;
  }
  getHeaders(): Record<string, string> {
    return {};
  }
}

class FormDataSerializer extends Serializer {
  getBody(): BodyInit | null {
    const body = new FormData();
    for (const prop of this.props.inputBody) {
      for (const item of wireItems(this.input[prop])) {
        body.append(prop, item);
      }
    }
    return body;
  }
  getHeaders(): Record<string, string> {
    return {
      Accept: 'application/json',
    };
  }
}

// A text or binary body is the caller's own string or Blob, sent as is.
class RawSerializer extends Serializer {
  getBody(): BodyInit | null {
    return this.input.$body;
  }
  getHeaders(): Record<string, string> {
    return {
      'Content-Type': this.props.contentType,
    };
  }
}

export function json(input: Input, props: Props): JsonSerializer {
  return new JsonSerializer(input, props);
}
export function urlencoded(input: Input, props: Props): UrlencodedSerializer {
  return new UrlencodedSerializer(input, props);
}
export function empty(input: Input, props: Props): EmptySerializer {
  return new EmptySerializer(input, props);
}
export function formdata(input: Input, props: Props): FormDataSerializer {
  return new FormDataSerializer(input, props);
}
export function text(input: Input, props: Props): RawSerializer {
  return new RawSerializer(input, props);
}
export function binary(input: Input, props: Props): RawSerializer {
  return new RawSerializer(input, props);
}

export function toRequest(
  method: Method,
  path: string,
  serializer: Serializer,
  baseUrl: string,
): RequestConfig {
  const input = serializer.serialize(path, baseUrl);
  return {
    url: input.url,
    init: {
      method: method,
      headers: new Headers(input.headers),
      ...(method === 'GET' ? {} : { body: input.body }),
    },
  };
}
