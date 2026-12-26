/** The runtime's response class of each status code. */
const statusMap: ReadonlyMap<string, string> = new Map([
  ['200', 'Ok'],
  ['201', 'Created'],
  ['202', 'Accepted'],
  ['204', 'NoContent'],
  ['400', 'BadRequest'],
  ['401', 'Unauthorized'],
  ['402', 'PaymentRequired'],
  ['403', 'Forbidden'],
  ['404', 'NotFound'],
  ['405', 'MethodNotAllowed'],
  ['406', 'NotAcceptable'],
  ['409', 'Conflict'],
  ['412', 'PreconditionFailed'],
  ['413', 'PayloadTooLarge'],
  ['410', 'Gone'],
  ['415', 'UnsupportedMediaType'],
  ['422', 'UnprocessableEntity'],
  ['429', 'TooManyRequests'],
  ['500', 'InternalServerError'],
  ['501', 'NotImplemented'],
  ['502', 'BadGateway'],
  ['503', 'ServiceUnavailable'],
  ['504', 'GatewayTimeout'],
]);

export default statusMap;
