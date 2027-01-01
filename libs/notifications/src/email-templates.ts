import { EmailSendError } from './email-send-error';
import { EmailTemplateRenderer } from './email-template-renderer';
import type {
  EmailTemplateRequest,
  RenderedEmail,
} from './email-template-renderer';

/** Regla de un valor: ¿es válido? */
type Rule = (value: string) => boolean;
type Rules = Readonly<Record<string, Rule>>;

/** Controles, saltos de línea, sustitutos sueltos y cambios de dirección. */
const UNSAFE_TEXT =
  /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
/** ASCII visible sin comillas, ángulos, acento grave ni barra invertida. */
const HTTPS_URL = /^https:\/\/(?:(?!["'<>\\`])[\x21-\x7e])+$/;
const OTP = /^[A-Za-z0-9]{4,16}$/;
const MAX_NAME_LENGTH = 120;
const MAX_URL_LENGTH = 1_000;

/** Caracteres que no se ven y podrían partir un dominio. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;
/** `//` de una URL, o un dominio: un punto entre letras o dígitos y 2+ letras. */
const ADDRESS = /\/\/|[\p{L}\p{M}\p{N}][.\u3002]\p{L}[\p{L}\p{M}]/u;

/**
 * Muchos clientes de correo convierten en enlace una dirección escrita como
 * texto: quien controle un nombre podría usar el correo para phishing. NFKC
 * iguala los puntos y barras de otros anchos. También rechaza una abreviatura
 * sin espacio («Ma.Fernanda»): no se distingue de un dominio.
 */
const hasAddress = (value: string): boolean =>
  ADDRESS.test(value.normalize('NFKC').replace(INVISIBLE, ''));

/** Nombre de persona o empresa. */
const name: Rule = (value) =>
  value.trim() !== '' &&
  value.length <= MAX_NAME_LENGTH &&
  !UNSAFE_TEXT.test(value) &&
  !hasAddress(value);

const otpCode: Rule = (value) => OTP.test(value);

/** Enlace que puede llevar un token: solo se admite en `secrets`. */
const secretUrl: Rule = (value) => {
  if (
    value.length > MAX_URL_LENGTH ||
    !HTTPS_URL.test(value) ||
    !URL.canParse(value)
  ) {
    return false;
  }
  const { username, password } = new URL(value);
  return username === '' && password === '';
};

/**
 * Enlace sin secretos: sin query, fragmento ni parámetros de ruta (`;t=`), donde
 * suele ir un token. Uno en la propia ruta no se distingue: el enlace debe salir
 * de la configuración del servidor.
 */
const publicUrl: Rule = (value) => secretUrl(value) && !/[?#;=]/.test(value);

type Block =
  | { readonly text: string }
  | { readonly code: string }
  | { readonly link: string; readonly label: string };

interface Content {
  readonly subject: string;
  /** De aquí salen el HTML y el texto, así que siempre dicen lo mismo. */
  readonly body: readonly Block[];
}

interface Template {
  readonly variables: Rules;
  readonly secrets: Rules;
  content(values: Readonly<Record<string, string>>): Content;
}

/** Comprueba que `content` solo usa los valores que la plantilla declara. */
function define<V extends string, S extends string = never>(template: {
  readonly variables: Readonly<Record<V, Rule>>;
  readonly secrets: Readonly<Record<S, Rule>>;
  content(values: Readonly<Record<V | S, string>>): Content;
}): Template {
  return template;
}

/**
 * Plantillas por código y versión. Una versión publicada no se modifica, ni
 * tampoco `toHtml` ni `toText`: los reintentos repiten la clave idempotente y
 * Resend rechaza la misma clave con otro contenido. Un cambio es otra versión.
 */
const TEMPLATES = {
  otp: {
    1: define({
      variables: { firstName: name },
      secrets: { otp: otpCode },
      content: ({ firstName, otp }) => ({
        subject: 'Tu código de verificación',
        body: [
          { text: `Hola, ${firstName}:` },
          { text: 'Usa este código para verificar tu identidad:' },
          { code: otp },
          {
            text: 'No lo compartas con nadie. Si no lo solicitaste, ignora este mensaje.',
          },
        ],
      }),
    }),
  },
  invitation: {
    1: define({
      variables: { firstName: name, companyName: name },
      secrets: { invitationUrl: secretUrl },
      content: ({ firstName, companyName, invitationUrl }) => ({
        subject: `Invitación para unirte a ${companyName}`,
        body: [
          { text: `Hola, ${firstName}:` },
          {
            text: `${companyName} te invita a crear tu cuenta en Mini HR.`,
          },
          { link: invitationUrl, label: 'Aceptar la invitación' },
          {
            text: 'Este enlace es personal: no lo compartas. Si no esperabas esta invitación, ignora este mensaje.',
          },
        ],
      }),
    }),
  },
  welcome: {
    1: define({
      variables: { firstName: name, companyName: name, loginUrl: publicUrl },
      secrets: {},
      content: ({ firstName, companyName, loginUrl }) => ({
        subject: `Te damos la bienvenida a ${companyName}`,
        body: [
          { text: `Hola, ${firstName}:` },
          {
            text: `Tu cuenta de ${companyName} en Mini HR ya está lista.`,
          },
          { link: loginUrl, label: 'Iniciar sesión' },
        ],
      }),
    }),
  },
  'password-recovery': {
    1: define({
      variables: { firstName: name },
      secrets: { resetUrl: secretUrl },
      content: ({ firstName, resetUrl }) => ({
        subject: 'Restablece tu contraseña',
        body: [
          { text: `Hola, ${firstName}:` },
          { text: 'Recibimos una solicitud para restablecer tu contraseña.' },
          { link: resetUrl, label: 'Restablecer la contraseña' },
          {
            text: 'Este enlace es personal: no lo compartas. Si no lo solicitaste, ignora este mensaje: tu contraseña no cambiará.',
          },
        ],
      }),
    }),
  },
} satisfies Record<string, Record<number, Template>>;

/** `templateCode` de API.md §12.1. */
export type EmailTemplateCode = keyof typeof TEMPLATES;

/** `templateVersion` con la que se encola hoy cada plantilla. */
export const EMAIL_TEMPLATE_VERSIONS: Readonly<
  Record<EmailTemplateCode, number>
> = { otp: 1, invitation: 1, welcome: 1, 'password-recovery': 1 };

const REGISTRY = new Map<string, Template>(
  Object.entries(TEMPLATES).flatMap(([code, versions]) =>
    Object.entries(versions).map(([version, template]): [string, Template] => [
      `${code}@${version}`,
      template,
    ]),
  ),
);
const SECRET_NAMES = new Set(
  [...REGISTRY.values()].flatMap(({ secrets }) => Object.keys(secrets)),
);

/** ¿Alguna plantilla declara este nombre como secreto? */
export function isTemplateSecret(variable: string): boolean {
  return SECRET_NAMES.has(variable);
}

/**
 * ¿Lleva secretos un correo de esta plantilla? Se borran al enviarlo, así que no
 * se puede repetir. Una plantilla desconocida cuenta como que sí.
 */
export function carriesSecrets(code: string, version: number): boolean {
  const template = REGISTRY.get(`${code}@${version}`);
  return !template || Object.keys(template.secrets).length > 0;
}

/** El error nombra el campo declarado; nunca un valor ni un nombre ajeno. */
function invalid(reason: string): EmailSendError {
  return new EmailSendError('invalid_job', { reason });
}

function check(
  group: 'variables' | 'secrets',
  rules: Rules,
  values: Readonly<Record<string, unknown>>,
): void {
  if (Object.keys(values).some((key) => !Object.hasOwn(rules, key))) {
    throw invalid(`sobra un valor en ${group}`);
  }
  for (const [key, rule] of Object.entries(rules)) {
    if (!Object.hasOwn(values, key)) throw invalid(`falta ${key} en ${group}`);
    const value = values[key];
    if (typeof value !== 'string' || !rule(value)) {
      throw invalid(`${key} no es válido en ${group}`);
    }
  }
}

/**
 * Comprueba que la plantilla existe y que los valores son los que declara, ni
 * uno más. Se usa al encolar y al generar. Lanza `EmailSendError`, sin valores.
 */
export function assertTemplateValues(request: EmailTemplateRequest): Template {
  const { template: code, templateVersion, variables, secrets } = request;
  const template = REGISTRY.get(`${code}@${templateVersion}`);
  if (!template) throw new EmailSendError('template_unavailable');
  check('variables', template.variables, variables);
  check('secrets', template.secrets, secrets);
  return template;
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

function blockToHtml(block: Block): string {
  if ('code' in block) {
    return `<p style="font-size:28px;font-weight:bold;letter-spacing:4px">${escapeHtml(block.code)}</p>`;
  }
  if ('link' in block) {
    const url = escapeHtml(block.link);
    return [
      `<p><a href="${url}" style="display:inline-block;padding:12px 20px;background:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px">${escapeHtml(block.label)}</a></p>`,
      `<p style="font-size:13px;color:#4b5563">Si el botón no funciona, copia esta dirección en tu navegador:<br>${url}</p>`,
    ].join('\n');
  }
  return `<p>${escapeHtml(block.text)}</p>`;
}

function toHtml(body: readonly Block[]): string {
  return [
    '<!doctype html>',
    '<html lang="es">',
    '<head><meta charset="utf-8"></head>',
    '<body style="margin:0;padding:24px;font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#111827">',
    ...body.map(blockToHtml),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function toText(body: readonly Block[]): string {
  const blocks = body.map((block) => {
    if ('code' in block) return block.code;
    if ('link' in block) return `${block.label}:\n${block.link}`;
    return block.text;
  });
  return `${blocks.join('\n\n')}\n`;
}

/** Plantillas en código (BE-07-003). No guarda ni registra nada. */
export class CodeTemplateRenderer extends EmailTemplateRenderer {
  render(request: EmailTemplateRequest): RenderedEmail {
    const { variables, secrets } = request;
    const { subject, body } = assertTemplateValues(request).content({
      ...variables,
      ...secrets,
    });
    return { subject, html: toHtml(body), text: toText(body) };
  }
}
