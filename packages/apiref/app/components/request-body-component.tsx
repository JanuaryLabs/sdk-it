import { Separator } from '@zukhruf/shadcn';
import React, { Fragment } from 'react';

import { resolveRef } from '@sdk-it/core/ref.js';
import type { IR, OurRequestBodyObject } from '@sdk-it/spec';
import { isBlank } from '@sdk-it/spec/json.js';

import { Description } from './description.tsx';
import { SchemaComponent } from './schema-component.tsx';

interface RequestBodyComponentProps {
  requestBody: OurRequestBodyObject;
  spec: IR;
  className?: string;
}

export const RequestBodyComponent: React.FC<RequestBodyComponentProps> = ({
  requestBody,
  spec,
  className,
}) => {
  const isEmpty = requestBody.content['application/empty'];
  if (isEmpty) {
    return null;
  }

  return (
    <div className={className}>
      <h4 className="text-lg font-semibold">Request Body</h4>

      <Description description={requestBody.description} />

      {Object.entries(requestBody.content).map(([contentType, mediaType]) => {
        let schema = resolveRef(spec, mediaType.schema);

        if (schema.type !== 'object') {
          schema = {
            type: 'object',
            required: [requestBody.required ? '$body' : ''],
            properties: {
              $body: schema,
            },
          };
        }
        const required = isBlank(schema.required) ? [] : schema.required;
        return (
          <div key={contentType}>
            <div className="space-y-1">
              {Object.entries(schema.properties ?? {}).map(
                ([propName, propSchema]) => (
                  <Fragment key={propName}>
                    <Separator className="my-4" />
                    <SchemaComponent
                      key={propName}
                      name={propName}
                      schema={propSchema}
                      required={required.includes(propName)}
                      level={0}
                      isNested
                    />
                  </Fragment>
                ),
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
