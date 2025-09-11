/* eslint-disable camelcase */
const GOOGLE_CLOUD_TRACE_ID = 'logging.googleapis.com/trace';
const GOOGLE_CLOUD_SPAN_ID = 'logging.googleapis.com/spanId';
const GOOGLE_CLOUD_TRACE_SAMPLED = 'logging.googleapis.com/trace_sampled';
/**
 * Pino configuration for google cloud observability. Tweaks message and timestamp,
 * adds trace context attributes, and injects severity level.
 * Adapted from https://cloud.google.com/trace/docs/setup/nodejs-ot#config-structured-logging.
 */
export const GoogleCloudLoggerConfig = {
    messageKey: 'message',
    // Same as pino.stdTimeFunctions.isoTime but uses "timestamp" key instead of "time"
    timestamp() {
        return `,"timestamp":"${new Date(Date.now()).toISOString()}"`;
    },
    formatters: {
        log(object) {
            // Add trace context attributes following Cloud Logging structured log format described
            // in https://cloud.google.com/logging/docs/structured-logging#special-payload-fields
            const { trace_id, span_id, trace_flags, ...rest } = object;
            if (trace_id && span_id) {
                return {
                    [GOOGLE_CLOUD_TRACE_ID]: trace_id,
                    [GOOGLE_CLOUD_SPAN_ID]: span_id,
                    [GOOGLE_CLOUD_TRACE_SAMPLED]: trace_flags ? trace_flags === '01' : undefined,
                    trace_flags, // Keep the original trace_flags for otel-pino-stream
                    ...rest,
                };
            }
            return object;
        },
        level(label, level) {
            // Inspired by https://github.com/pinojs/pino/issues/726#issuecomment-605814879
            // Severity labels https://cloud.google.com/logging/docs/reference/v2/rest/v2/LogEntry#LogSeverity
            let severity;
            switch (label) {
                case 'trace':
                case 'debug':
                    severity = 'DEBUG';
                    break;
                case 'verbose':
                case 'info':
                    severity = 'INFO';
                    break;
                case 'warn':
                    severity = 'WARNING';
                    break;
                case 'error':
                    severity = 'ERROR';
                    break;
                case 'fatal':
                    severity = 'CRITICAL';
                    break;
                default:
                    severity = 'DEFAULT';
                    break;
            }
            return { severity, level };
        },
    },
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiZ2Nsb3VkLWxvZ2dlci1jb25maWcuanMiLCJzb3VyY2VSb290IjoiIiwic291cmNlcyI6WyJnY2xvdWQtbG9nZ2VyLWNvbmZpZy50cyJdLCJuYW1lcyI6W10sIm1hcHBpbmdzIjoiQUFHQSw4QkFBOEI7QUFFOUIsTUFBTSxxQkFBcUIsR0FBRyw4QkFBOEIsQ0FBQztBQUM3RCxNQUFNLG9CQUFvQixHQUFHLCtCQUErQixDQUFDO0FBQzdELE1BQU0sMEJBQTBCLEdBQUcsc0NBQXNDLENBQUM7QUFFMUU7Ozs7R0FJRztBQUNILE1BQU0sQ0FBQyxNQUFNLHVCQUF1QixHQUFHO0lBQ3JDLFVBQVUsRUFBRSxTQUFTO0lBQ3JCLG1GQUFtRjtJQUNuRixTQUFTO1FBQ1AsT0FBTyxpQkFBaUIsSUFBSSxJQUFJLENBQUMsSUFBSSxDQUFDLEdBQUcsRUFBRSxDQUFDLENBQUMsV0FBVyxFQUFFLEdBQUcsQ0FBQztJQUNoRSxDQUFDO0lBQ0QsVUFBVSxFQUFFO1FBQ1YsR0FBRyxDQUFDLE1BQStCO1lBQ2pDLHVGQUF1RjtZQUN2RixxRkFBcUY7WUFDckYsTUFBTSxFQUFFLFFBQVEsRUFBRSxPQUFPLEVBQUUsV0FBVyxFQUFFLEdBQUcsSUFBSSxFQUFFLEdBQUcsTUFBTSxDQUFDO1lBRTNELElBQUksUUFBUSxJQUFJLE9BQU8sRUFBRSxDQUFDO2dCQUN4QixPQUFPO29CQUNMLENBQUMscUJBQXFCLENBQUMsRUFBRSxRQUFRO29CQUNqQyxDQUFDLG9CQUFvQixDQUFDLEVBQUUsT0FBTztvQkFDL0IsQ0FBQywwQkFBMEIsQ0FBQyxFQUFFLFdBQVcsQ0FBQyxDQUFDLENBQUMsV0FBVyxLQUFLLElBQUksQ0FBQyxDQUFDLENBQUMsU0FBUztvQkFDNUUsV0FBVyxFQUFFLHFEQUFxRDtvQkFDbEUsR0FBRyxJQUFJO2lCQUNSLENBQUM7WUFDSixDQUFDO1lBQ0QsT0FBTyxNQUFNLENBQUM7UUFDaEIsQ0FBQztRQUNELEtBQUssQ0FBQyxLQUFhLEVBQUUsS0FBYTtZQUNoQywrRUFBK0U7WUFDL0Usa0dBQWtHO1lBQ2xHLElBQUksUUFBZ0IsQ0FBQztZQUVyQixRQUFRLEtBQXdDLEVBQUUsQ0FBQztnQkFDakQsS0FBSyxPQUFPLENBQUM7Z0JBQ2IsS0FBSyxPQUFPO29CQUNWLFFBQVEsR0FBRyxPQUFPLENBQUM7b0JBQ25CLE1BQU07Z0JBQ1IsS0FBSyxTQUFTLENBQUM7Z0JBQ2YsS0FBSyxNQUFNO29CQUNULFFBQVEsR0FBRyxNQUFNLENBQUM7b0JBQ2xCLE1BQU07Z0JBQ1IsS0FBSyxNQUFNO29CQUNULFFBQVEsR0FBRyxTQUFTLENBQUM7b0JBQ3JCLE1BQU07Z0JBQ1IsS0FBSyxPQUFPO29CQUNWLFFBQVEsR0FBRyxPQUFPLENBQUM7b0JBQ25CLE1BQU07Z0JBQ1IsS0FBSyxPQUFPO29CQUNWLFFBQVEsR0FBRyxVQUFVLENBQUM7b0JBQ3RCLE1BQU07Z0JBQ1I7b0JBQ0UsUUFBUSxHQUFHLFNBQVMsQ0FBQztvQkFDckIsTUFBTTtZQUNWLENBQUM7WUFFRCxPQUFPLEVBQUUsUUFBUSxFQUFFLEtBQUssRUFBRSxDQUFDO1FBQzdCLENBQUM7S0FDRjtDQUMyQixDQUFDIn0=